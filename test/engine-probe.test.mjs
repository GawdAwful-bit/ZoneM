import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectPe, inspectSource } from '../harness/engine-probe.mjs';

const script = fileURLToPath(new URL('../harness/engine-probe.mjs', import.meta.url));

function pe({ direct, delay, is64 = true, delayVa = false } = {}) {
  const image = Buffer.alloc(0x600);
  const opt = 0x98;
  const size = is64 ? 240 : 224;
  const directories = opt + (is64 ? 112 : 96);
  const section = opt + size;
  image.writeUInt16LE(0x5a4d, 0);
  image.writeUInt32LE(0x80, 0x3c);
  image.writeUInt32LE(0x4550, 0x80);
  image.writeUInt16LE(is64 ? 0x8664 : 0x14c, 0x84);
  image.writeUInt16LE(1, 0x86);
  image.writeUInt16LE(size, 0x94);
  image.writeUInt16LE(is64 ? 0x20b : 0x10b, opt);
  if (is64) image.writeBigUInt64LE(0x140000000n, opt + 24);
  else image.writeUInt32LE(0x400000, opt + 28);
  image.writeUInt32LE(0x200, opt + 60);
  image.writeUInt32LE(16, directories - 4);
  image.writeUInt32LE(0x1000, section + 12);
  image.writeUInt32LE(0x400, section + 16);
  image.writeUInt32LE(0x200, section + 20);
  if (direct) {
    image.writeUInt32LE(0x1000, directories + 8);
    image.writeUInt32LE(40, directories + 12);
    image.writeUInt32LE(0x1100, 0x20c);
    image.write(direct, 0x300, 'ascii');
  }
  if (delay) {
    image.writeUInt32LE(0x1040, directories + 13 * 8);
    image.writeUInt32LE(64, directories + 13 * 8 + 4);
    image.writeUInt32LE(delayVa ? 0 : 1, 0x240);
    image.writeUInt32LE(delayVa ? 0x401140 : 0x1140, 0x244);
    image.write(delay, 0x340, 'ascii');
  }
  return image;
}

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-engine-probe-'));
  const files = new Set();
  const directories = new Set([root]);
  t.after(() => {
    for (const file of files) rmSync(file, { force: true });
    for (const directory of [...directories].reverse()) rmdirSync(directory);
  });
  return {
    root,
    write(relative, data) {
      const path = join(root, relative);
      const parents = [];
      for (let dir = dirname(path); dir !== root; dir = dirname(dir)) parents.unshift(dir);
      for (const dir of parents) directories.add(dir);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
      files.add(path);
      return path;
    },
  };
}

test('reads direct and delayed renderer imports from a synthetic PE32+ image', () => {
  assert.deepEqual(inspectPe(pe({ direct: 'D3D11.dll', delay: 'sl.interposer.dll' })), {
    format: 'PE32+', machine: 0x8664, amd64: true,
    direct: ['d3d11.dll'], delay: ['sl.interposer.dll'], graphics: ['d3d11.dll', 'sl.interposer.dll'],
  });
  assert.deepEqual(inspectPe(pe({ direct: 'kernel32.dll' })).graphics, []);
});

test('reads legacy VA-based delay descriptors and detects non-AMD64 candidates', () => {
  const result = inspectPe(pe({ delay: 'dxgi.dll', delayVa: true, is64: false }));
  assert.equal(result.format, 'PE32');
  assert.equal(result.amd64, false);
  assert.deepEqual(result.graphics, ['dxgi.dll']);
});

test('rejects truncated or unterminated PE import data', () => {
  assert.throws(() => inspectPe(Buffer.alloc(64)), /Invalid or unsupported PE/);
  assert.throws(() => inspectPe(pe({ direct: 'd3d11.dll' }).subarray(0, 0x310)), /Invalid or unsupported PE/);
  const missingTerminator = pe({ direct: 'd3d11.dll' });
  missingTerminator.writeUInt32LE(0x1100, 0x220);
  assert.throws(() => inspectPe(missingTerminator), /Invalid or unsupported PE/);
});

test('source inspection reports missing dependencies and LFS placeholders', (t) => {
  const fixture = temporary(t);
  fixture.write('src/engine-vs2026.sln', 'synthetic');
  fixture.write('sdk/libraries/x64/d3dx11.lib', 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\n');
  const result = inspectSource(fixture.root);
  assert.equal(result.pinned, false);
  assert.equal(result.baseline, false);
  assert.equal(result.files['src/engine-vs2026.sln'], 'present');
  assert.equal(result.files['sdk/libraries/x64/d3dx11.lib'], 'lfs-pointer');
  assert.equal(result.files['src/3rd party/optick-git/src/optick.h'], 'missing');
});

test('CLI reports artifact evidence and gives distinct gate and usage exits', (t) => {
  const fixture = temporary(t);
  const linked = fixture.write('with imports.exe', pe({ delay: 'd3dcompiler_47.dll' }));
  const clean = fixture.write('without imports.exe', pe({ direct: 'kernel32.dll' }));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const rejected = run('--binary', linked, '--reject-graphics-imports');
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.deepEqual(JSON.parse(rejected.stdout).binary.graphics, ['d3dcompiler_47.dll']);
  assert.equal(run('--binary', clean, '--reject-graphics-imports').status, 0);
  assert.equal(run('--require-baseline').status, 2);
  assert.equal(run('--source', fixture.root, '--require-baseline').status, 1);
});
