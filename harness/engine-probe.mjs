import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PIN = '5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12';
const solution = 'src/engine-vs2026.sln';
const engineFiles = [solution, 'src/xrEngine/xrEngine.vcxproj', 'src/xrEngine/EngineAPI.cpp'];
const buildInputs = [
  'src/3rd party/optick-git/src/optick.h',
  'src/3rd party/luajit-2/src/luajit.vcxproj',
  'sdk/include/dxsdk/D3DX11.h',
  'sdk/libraries/x64/d3dx11.lib',
  'sdk/libraries/x64/nvapi.lib',
  'src/3rd party/streamline-sdk-v2.11.1/lib/x64/sl.interposer.lib',
  'src/3rd party/FidelityFX-SDK-release-FSR3/FidelityFX/lib/ffx_backend_dx11_x64.lib',
];

function command(file, args, options = {}) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true, timeout: 8000, ...options }).trim();
  } catch {
    return null;
  }
}

function fileState(path) {
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size === 0) return 'missing';
    const fd = openSync(path, 'r');
    try {
      const bytes = Buffer.alloc(64);
      const count = readSync(fd, bytes);
      return bytes.toString('ascii', 0, count).startsWith('version https://git-lfs.github.com/spec/v1')
        ? 'lfs-pointer'
        : 'present';
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'missing';
    throw error;
  }
}

function readDirectory(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

export function inspectSource(root) {
  const absolute = resolve(root);
  const files = Object.fromEntries([...engineFiles, ...buildInputs].map((file) => [
    file, fileState(join(absolute, file)),
  ]));
  const prefix = command('git', ['--no-optional-locks', '-C', absolute, 'rev-parse', '--show-prefix']);
  const commit = prefix === ''
    ? command('git', ['--no-optional-locks', '-C', absolute, 'rev-parse', 'HEAD'])
    : null;
  const baseline = commit === PIN && Object.values(files).every((state) => state === 'present');
  return { root: absolute, commit, pinned: commit === PIN, files, baseline };
}

export function inspectTools() {
  const git = command('git', ['--version']);
  const gitLfs = git && command('git', ['lfs', 'version']);
  const windows = process.platform === 'win32';
  const programFiles = process.env['ProgramFiles(x86)'];
  const kits = programFiles && join(programFiles, 'Windows Kits', '10');
  const sdkVersions = windows && kits
    ? readDirectory(join(kits, 'Include')).filter((version) => [
        join('Include', version, 'um', 'Windows.h'),
        join('Lib', version, 'um', 'x64', 'kernel32.lib'),
      ].every((file) => fileState(join(kits, file)) === 'present')).sort()
    : [];
  const vswhere = programFiles && join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const installation = windows && vswhere && fileState(vswhere) === 'present'
    ? command(vswhere, ['-latest', '-products', '*', '-version', '[18.0,19.0)', '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'])
    : null;
  const msbuildPath = installation && join(installation, 'MSBuild', 'Current', 'Bin', 'amd64', 'MSBuild.exe');
  const msbuild = msbuildPath && fileState(msbuildPath) === 'present' ? msbuildPath : null;
  return {
    platform: process.platform, git, gitLfs, sdkVersions, visualStudio2026: installation, msbuild,
    baseline: Boolean(windows && git && gitLfs && msbuild && sdkVersions.length),
  };
}

// Parse the named import tables without loading or executing the PE file.
export function inspectPe(data) {
  const bad = () => { throw Error('Invalid or unsupported PE import layout'); };
  const within = (offset, size) => Number.isSafeInteger(offset) && offset >= 0 && offset + size <= data.length;
  if (data.length < 64 || data.readUInt16LE(0) !== 0x5a4d) bad();
  const pe = data.readUInt32LE(0x3c);
  if (!within(pe, 24) || data.readUInt32LE(pe) !== 0x4550) bad();
  const machine = data.readUInt16LE(pe + 4);
  const sections = data.readUInt16LE(pe + 6);
  const optionalSize = data.readUInt16LE(pe + 20);
  const optional = pe + 24;
  if (optionalSize < 2 || !within(optional, optionalSize + sections * 40)) bad();
  const magic = data.readUInt16LE(optional);
  const pe64 = magic === 0x20b;
  if (!pe64 && magic !== 0x10b) bad();
  const directories = pe64 ? 112 : 96;
  if (optionalSize < directories) bad();
  const directoryCount = data.readUInt32LE(optional + directories - 4);
  if (directoryCount > (optionalSize - directories) / 8) bad();
  const headersSize = data.readUInt32LE(optional + 60);
  if (!sections || sections > 96 || headersSize < optional + optionalSize + sections * 40 ||
      !within(0, headersSize)) bad();
  const imageBase = pe64 ? data.readBigUInt64LE(optional + 24) : BigInt(data.readUInt32LE(optional + 28));
  const ranges = [{ rva: 0, offset: 0, size: headersSize }];
  for (let index = 0; index < sections; index++) {
    const entry = optional + optionalSize + index * 40;
    ranges.push({
      rva: data.readUInt32LE(entry + 12),
      size: data.readUInt32LE(entry + 16),
      offset: data.readUInt32LE(entry + 20),
    });
  }
  function locate(rva, size) {
    const range = ranges.find((item) => rva >= item.rva && rva - item.rva + size <= item.size);
    if (!range || !within(range.offset, range.size)) bad();
    return { offset: range.offset + rva - range.rva, end: range.offset + range.size };
  }
  function dllName(rva) {
    if (!rva) bad();
    const { offset, end } = locate(rva, 1);
    const stop = data.indexOf(0, offset);
    if (stop <= offset || stop >= end || stop - offset > 260) bad();
    const name = data.toString('latin1', offset, stop).toLowerCase();
    if (!/^[\x21-\x7e]+$/.test(name)) bad();
    return name;
  }
  function imports(index, stride, nameOffset) {
    if (index >= directoryCount) return [];
    const directory = optional + directories + index * 8;
    const rva = data.readUInt32LE(directory);
    const size = data.readUInt32LE(directory + 4);
    if (!rva && !size) return [];
    if (!rva || size < stride) bad();
    const { offset } = locate(rva, size);
    const names = new Set();
    for (let entry = offset; entry + stride <= offset + size; entry += stride) {
      if (data.subarray(entry, entry + stride).every((value) => value === 0)) return [...names].sort();
      let nameRva = data.readUInt32LE(entry + nameOffset);
      if (index === 13 && (data.readUInt32LE(entry) & 1) === 0) {
        const relative = BigInt(nameRva) - imageBase;
        if (relative <= 0n || relative > 0xffffffffn) bad();
        nameRva = Number(relative);
      }
      names.add(dllName(nameRva));
    }
    bad();
  }

  const direct = imports(1, 20, 12);
  const delay = imports(13, 32, 4);
  const graphics = [...new Set([...direct, ...delay])].filter((dll) =>
    /^(?:d3d(?:8|9|10(?:_1)?|11|12(?:core)?|x[0-9_]+|compiler(?:_[0-9]+)?)|dxgi|ddraw|opengl32|vulkan-1|nvapi(?:64)?|sl\.[a-z0-9_.-]+|xrrender[a-z0-9_-]*)\.dll$/i.test(dll),
  ).sort();
  return { format: pe64 ? 'PE32+' : 'PE32', machine, amd64: pe64 && machine === 0x8664, direct, delay, graphics };
}

const usage = 'Usage: node harness/engine-probe.mjs [--source DIR] [--binary FILE] [--require-baseline] [--reject-graphics-imports]';

function main(args) {
  let source, binary;
  const flags = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (flags.has(arg)) throw Error(usage);
    flags.add(arg);
    switch (arg) {
      case '--source':
      case '--binary': {
        const value = args[++i];
        if (!value || value.startsWith('--')) throw Error(usage);
        if (arg === '--source') source = value;
        else binary = value;
        break;
      }
      case '--require-baseline':
      case '--reject-graphics-imports':
        break;
      default:
        throw Error(usage);
    }
  }
  if ((flags.has('--require-baseline') && !source) || (flags.has('--reject-graphics-imports') && !binary))
    throw Error(usage);

  const report = { pin: PIN, solution, configuration: 'DX11', platform: 'x64', tools: inspectTools() };
  if (source) report.source = inspectSource(source);
  if (binary) {
    const file = statSync(binary);
    if (!file.isFile() || file.size > 128 * 1024 * 1024) throw Error('Expected a PE artifact of at most 128 MiB');
    report.binary = inspectPe(readFileSync(binary));
  }
  console.log(JSON.stringify(report, null, 2));
  if ((flags.has('--require-baseline') && !(report.source.baseline && report.tools.baseline)) ||
      (flags.has('--reject-graphics-imports') && (!report.binary.amd64 || report.binary.graphics.length)))
    process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
