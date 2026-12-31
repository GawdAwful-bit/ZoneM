import { execFile } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const sampler = fileURLToPath(new URL('./graphics-sample.ps1', import.meta.url));
const graphicsModule = /^(?:d3d(?:8|9|10(?:_1|warp)?|11(?:on12)?|12(?:core|warp)?)|d3dx(?:9|10|11)_\d+|d3dcompiler_\d+|dxgi|dxcore|opengl32|vulkan-1|dxil|dxcompiler|nvwgf2umx|amdxx64|igd10iumd64)\.dll$/i;
const decimalInteger = /^(?:0|[1-9][0-9]{0,19})$/;
const captureLimit = 4 * 1024 * 1024;
const presentLimit = 32 * 1024 * 1024;

function integer(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error(`Invalid ${label}.`);
  return value;
}

function readText(path, limit) {
  if (!statSync(path).isFile()) throw Error('Input must be a regular file within the size limit.');
  const fd = openSync(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit) throw Error('Input must be a regular file within the size limit.');
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) throw Error('Input changed while reading.');
      offset += n;
    }
    if (fstatSync(fd).size !== info.size) throw Error('Input changed while reading.');
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

function qpc(value) {
  if (typeof value !== 'string' || !decimalInteger.test(value)) throw Error('Expected an integer QPC timestamp string.');
  return BigInt(value);
}

function binaryName(value) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing executable name.');
  return win32.basename(value.trim()).toLowerCase();
}

export function analyzeCapture(capture) {
  if (capture?.schema !== 1) throw Error('Invalid capture schema.');
  const { pid, executable, startedAt, samples, state } = capture;
  integer(pid, 1, 0x7fffffff, 'process ID');
  if (!['complete', 'process-exited', 'pid-reused'].includes(state) ||
      typeof startedAt !== 'string' || !startedAt.endsWith('Z') || !Number.isFinite(Date.parse(startedAt)) ||
      !Array.isArray(samples) || samples.length > 60 ||
      (state === 'complete' && samples.length === 0)) throw Error('Invalid capture metadata.');

  const name = binaryName(executable);
  const modules = new Set();
  let moduleSamples = 0;
  let gpuSamples = 0;
  let activeGpuSamples = 0;
  let mainWindowSamples = 0;
  let observedMainWindow = 0;
  let maximumGpuEnginePercent = null;
  let end = 0n;
  for (const sample of samples) {
    const begin = qpc(sample.qpcBegin);
    const finish = qpc(sample.qpcEnd);
    if (begin < end || finish < begin) throw Error('Runtime sample times overlap or run backwards.');
    end = finish;
    if (sample.modules !== null) {
      if (!Array.isArray(sample.modules) || !sample.modules.length ||
          sample.modules.some((module) => typeof module !== 'string' || !module)) throw Error('Invalid module sample.');
      moduleSamples++;
      for (const module of sample.modules) {
        const dll = binaryName(module);
        if (graphicsModule.test(dll)) modules.add(dll);
      }
    }
    if (sample.gpuEnginePercent !== null) {
      if (!Array.isArray(sample.gpuEnginePercent) ||
          sample.gpuEnginePercent.some((value) => !Number.isFinite(value) || value < 0)) throw Error('Invalid GPU sample.');
      gpuSamples++;
      if (sample.gpuEnginePercent.length) {
        const peak = sample.gpuEnginePercent.reduce((max, value) => Math.max(max, value), 0);
        maximumGpuEnginePercent = Math.max(maximumGpuEnginePercent ?? 0, peak);
        if (peak > 0) activeGpuSamples++;
      }
    }
    if (sample.hasMainWindow !== null) {
      if (typeof sample.hasMainWindow !== 'boolean') throw Error('Invalid window sample.');
      mainWindowSamples++;
      if (sample.hasMainWindow) observedMainWindow++;
    }
  }
  return {
    identity: { pid, executable: name, startedAt },
    window: samples.length ? { qpcBegin: samples[0].qpcBegin, qpcEnd: samples.at(-1).qpcEnd } : null,
    state,
    samples: samples.length,
    modules: { sampled: moduleSamples, graphicsDlls: [...modules].sort() },
    gpu: { sampled: gpuSamples, activeSamples: activeGpuSamples, maximumEnginePercent: maximumGpuEnginePercent },
    mainWindow: { sampled: mainWindowSamples, observedSamples: observedMainWindow },
  };
}

// PresentMon emits records on one physical line. Handle quoted fields, commas
// and escaped quotes, and reject truncated records instead of counting them.
function csvFields(line) {
  const fields = [];
  let cursor = 0;
  while (cursor <= line.length) {
    let field = '';
    if (line[cursor] === '"') {
      cursor++;
      let closed = false;
      while (cursor < line.length) {
        const character = line[cursor++];
        if (character !== '"') field += character;
        else if (line[cursor] === '"') { field += '"'; cursor++; }
        else { closed = true; break; }
      }
      if (!closed || (cursor < line.length && line[cursor] !== ',')) throw Error('Malformed quoted PresentMon CSV field.');
    } else {
      const delimiter = line.indexOf(',', cursor);
      const end = delimiter < 0 ? line.length : delimiter;
      field = line.slice(cursor, end);
      cursor = end;
      if (field.includes('"')) throw Error('Unexpected quote in PresentMon CSV field.');
    }
    fields.push(field);
    cursor++;
  }
  return fields;
}

export function analyzePresentMon(text, observation) {
  if (!observation.window) throw Error('A runtime observation window is required to correlate PresentMon.');
  const first = qpc(observation.window.qpcBegin);
  const last = qpc(observation.window.qpcEnd);
  const records = text.replace(/^\uFEFF/, '').matchAll(/[^\r\n]+/g);
  const header = csvFields(records.next().value?.[0] ?? '');
  const required = ['Application', 'ProcessID', 'CPUStartQPC', 'SwapChainAddress'];
  if (required.some((key) => header.filter((column) => column === key).length !== 1))
    throw Error('PresentMon 2.x CSV requires Application, ProcessID, SwapChainAddress and CPUStartQPC (--qpc_time).');
  const [name, pid, clock, swapChain] = required.map((key) => header.indexOf(key));
  const runtime = header.indexOf('PresentRuntime');
  const runtimes = new Set();
  const swapChains = new Set();
  let matched = 0;
  let outsideWindow = 0;
  let otherExecutables = 0;
  for (const [line] of records) {
    if (line.length > 8192) throw Error('PresentMon record exceeds the supported line size.');
    const row = csvFields(line);
    if (row.length !== header.length || !decimalInteger.test(row[pid])) throw Error('Malformed PresentMon CSV row.');
    if (row[pid] !== String(observation.identity.pid)) continue;
    if (binaryName(row[name]) !== observation.identity.executable) { otherExecutables++; continue; }
    const tick = qpc(row[clock]);
    if (tick < first || tick > last) { outsideWindow++; continue; }
    if (!/^0x[0-9a-f]{1,16}$/i.test(row[swapChain])) throw Error('Invalid PresentMon swap-chain address.');
    matched++;
    swapChains.add(BigInt(row[swapChain]));
    if (runtime !== -1 && row[runtime]) runtimes.add(row[runtime]);
  }
  return { matched, outsideWindow, otherExecutables, swapChains: swapChains.size, runtimes: [...runtimes].sort() };
}

export async function observeProcess(pid, { samples = 6, intervalMs = 1000 } = {}) {
  integer(pid, 1, 0x7fffffff, 'process ID');
  integer(samples, 1, 60, 'sample count');
  integer(intervalMs, 250, 5000, 'sampling interval');
  if ((samples - 1) * intervalMs > 120_000) throw Error('Capture interval exceeds 120 seconds.');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Live observations require 64-bit Node on Windows.');
  try {
    const { stdout } = await execute('pwsh.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-File', sampler,
      '-TargetId', String(pid), '-SampleCount', String(samples), '-IntervalMs', String(intervalMs),
    ], { encoding: 'utf8', windowsHide: true, maxBuffer: captureLimit, timeout: 15_000 + samples * (intervalMs + 2500) });
    return JSON.parse(stdout.replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('Live observations require PowerShell 7 (pwsh.exe) on PATH.', { cause: error });
    throw error;
  }
}

const usage = 'node native/graphics-probe.mjs (--pid PID [--samples N] [--interval-ms MS] | --replay FILE) [--presentmon CSV]';

async function main(args) {
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = args.slice(i, i + 2);
    if (!['--pid', '--samples', '--interval-ms', '--replay', '--presentmon'].includes(key) ||
        flags.has(key) || !value || value.startsWith('--')) throw Error(usage);
    flags.set(key, value);
  }
  const replay = flags.get('--replay');
  const pid = flags.get('--pid');
  if (Boolean(replay) === Boolean(pid) || (replay && (flags.has('--samples') || flags.has('--interval-ms')))) throw Error(usage);
  for (const key of ['--pid', '--samples', '--interval-ms']) {
    if (flags.has(key) && !decimalInteger.test(flags.get(key))) throw Error(`Invalid ${key}.`);
  }
  const stored = replay && JSON.parse(readText(replay, captureLimit));
  const capture = replay ? (stored?.capture ?? stored) : await observeProcess(Number(pid), {
    samples: Number(flags.get('--samples') ?? '6'), intervalMs: Number(flags.get('--interval-ms') ?? '1000'),
  });
  const observation = analyzeCapture(capture);
  const csv = flags.get('--presentmon');
  const presentMon = csv ? analyzePresentMon(readText(csv, presentLimit), observation) : null;
  const graphicsObserved = observation.modules.graphicsDlls.length > 0 || observation.gpu.activeSamples > 0 ||
    observation.mainWindow.observedSamples > 0 || (presentMon?.matched ?? 0) > 0;
  console.log(JSON.stringify({ capture, observation, presentMon,
    conclusion: graphicsObserved ? 'graphics-or-window-evidence-observed' : 'no-positive-evidence-in-this-window',
  }, null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 2;
  });
}
