import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker } from '../native/worker-dx11-probe.mjs';
import { enginePin } from '../native/worker-mode.mjs';

const maxLogBytes = 64 * 1024 * 1024;
const loopStart = '* [x-ray]: Starting Main Loop';
const precache = '* [x-ray]: Handled Necessary Textures Destruction';
const steady = '* ZoneM worker: steady-state scene drawing and presentation disabled';
const timestamp = /^(\*\s*)?\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/;

export function analyzeWorkerDx11Log(text) {
  if (typeof text !== 'string' || text.length > maxLogBytes) throw Error('Invalid worker DX11 log size.');
  let probe;
  let mainLoopReached = false;
  let precacheReached = false;
  let steadyWorkerReached = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(timestamp, (_matched, mark) => mark ? '* ' : '');
    if (line === marker || line.startsWith(marker + ' ')) {
      if (probe || mainLoopReached) throw Error('Expected one worker DX11 capability record before the main loop.');
      const [label, pin, mode, calls, duration, result, ...extra] = line.split(' ');
      if (label !== marker || pin !== enginePin || extra.length || !/^(?:0|[1-9][0-9]{0,11})$/.test(duration) ||
          !(mode === 'control' && calls === '1' && ['passed', 'failed'].includes(result) ||
            mode === 'bypass' && calls === '0' && duration === '0' && result === 'deferred'))
        throw Error('Invalid worker DX11 capability record.');
      probe = { mode, calls: Number(calls), elapsedMs: Number(duration), result };
    } else if (line === loopStart) {
      if (!probe || mainLoopReached) throw Error('Expected a single capability probe and main loop in a fresh worker log.');
      mainLoopReached = true;
    } else if (line === precache && mainLoopReached && !steadyWorkerReached) {
      precacheReached = true;
    } else if (line === steady) {
      if (!mainLoopReached || steadyWorkerReached) throw Error('Unexpected steady-worker marker in the worker DX11 log.');
      steadyWorkerReached = true;
    }
  }
  if (!probe) throw Error('No worker DX11 capability record. Check the build and worker opt-in flags.');
  const reachedSimulationLoop = mainLoopReached && precacheReached && steadyWorkerReached;
  return { pin: enginePin, ...probe, mainLoopReached, precacheReached, steadyWorkerReached, reachedSimulationLoop };
}

export function compareWorkerDx11Logs(controlLog, bypassLog) {
  const control = analyzeWorkerDx11Log(controlLog);
  const bypass = analyzeWorkerDx11Log(bypassLog);
  if (control.mode !== 'control' || bypass.mode !== 'bypass') throw Error('Supply control and bypass logs in that order.');
  return {
    verified: control.result === 'passed' && control.reachedSimulationLoop && bypass.reachedSimulationLoop,
    capabilityProbeCallsRemoved: control.calls - bypass.calls,
    controlTestElapsedMs: control.elapsedMs,
    control,
    bypass,
  };
}

function readLog(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > maxLogBytes) throw Error('Expected a regular engine log up to 64 MiB.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size)
      throw Error('Engine log changed before reading.');
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw Error('Engine log changed while reading.');
      offset += count;
    }
    const end = fstatSync(fd);
    if (end.size !== opened.size || end.mtimeMs !== opened.mtimeMs) throw Error('Use a closed engine log.');
    return bytes.toString('latin1');
  } finally { closeSync(fd); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [control, bypass, flag, ...extra] = process.argv.slice(2);
  if (!control || !bypass || control.startsWith('-') || bypass.startsWith('-') ||
      (flag && flag !== '--require-verified') || extra.length) {
    console.error('Usage: node harness/worker-dx11-probe.mjs CONTROL-LOG BYPASS-LOG [--require-verified]');
    process.exitCode = 2;
  } else {
    try {
      const report = compareWorkerDx11Logs(readLog(control), readLog(bypass));
      console.log(JSON.stringify(report, null, 2));
      if (flag && !report.verified) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
