import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { enginePin } from '../native/worker-mode.mjs';
import { marker } from '../native/worker-offscreen.mjs';
import { marker as softwareMarker } from '../native/worker-software.mjs';

const limit = 32 * 1024 * 1024;
const timestamp = /^(\*\s*)?\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/;
const main = '* [x-ray]: Starting Main Loop';
const steady = '* ZoneM worker: steady-state scene drawing and presentation disabled';
const dimensions = (value) => /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 16384;

export function analyzeWorkerOffscreen(text) {
  if (typeof text !== 'string' || text.length > limit) throw Error('Invalid worker offscreen log size.');
  let featureLevel;
  let capabilitySkipped = false;
  let frameEnded = false;
  let mainLoop = false;
  let steadyWorker = false;
  let destroyed = false;
  let failure = null;
  const targets = [];
  let smallSurface = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(timestamp, (_match, mark) => mark ? '* ' : '');
    if (line.startsWith(softwareMarker + ' ')) {
      const [, pin, mode, event, value, extra] = line.split(' ');
      if (pin !== enginePin || mode !== 'warp' || event === 'chain-created' || event === 'capability-request')
        throw Error('Unexpected presenting device or capability probe in the offscreen capture.');
      if (event === 'device-created') {
        if (featureLevel || value !== 'software' || !/^B[01]00$/.test(extra ?? '') || targets.length || failure)
          throw Error('Invalid real WARP device record.');
        featureLevel = extra;
      }
      if (event === 'failure') {
        if (failure || destroyed || !/^[a-z0-9-]{1,40}$/.test(value ?? '') || !/^[0-9A-F]{8}$/.test(extra ?? ''))
          throw Error('Invalid WARP failure record.');
        failure = { stage: value, hresult: extra };
      }
    } else if (line === main) {
      if (mainLoop || !targets.length || failure) throw Error('Unexpected offscreen main-loop marker.');
      mainLoop = true;
    } else if (line === steady) {
      if (steadyWorker || !mainLoop || !frameEnded || failure) throw Error('Unexpected steady worker marker.');
      steadyWorker = true;
    } else if (line === marker || line.startsWith(marker + ' ')) {
      const [, pin, event, first, second, ...rest] = line.split(' ');
      if (pin !== enginePin || failure || destroyed || rest.length) throw Error('Invalid or mixed worker offscreen capture.');
      if (event === 'target' && featureLevel && dimensions(first) && dimensions(second) && targets.length < 256) {
        if (smallSurface && (first !== '640' || second !== '360')) throw Error('Unexpected compact target size.');
        targets.push({ width: Number(first), height: Number(second) });
      } else if (first === undefined && event === 'small-surface' && (smallSurface || !targets.length)) {
        smallSurface = true;
      } else if (event === 'failure' && /^[a-z0-9-]{1,40}$/.test(first ?? '') && /^[0-9A-F]{8}$/.test(second ?? '')) {
        failure = { stage: first, hresult: second };
      } else if (first === undefined && event === 'capability-skipped' && !capabilitySkipped && !featureLevel) {
        capabilitySkipped = true;
      } else if (first === undefined && event === 'frame-end' && targets.length && !frameEnded) {
        frameEnded = true;
      } else if (first === undefined && event === 'destroyed' && targets.length) {
        destroyed = true;
      } else throw Error(`Invalid offscreen stage: ${event}.`);
    }
  }
  if (!featureLevel && !capabilitySkipped && !failure) throw Error('No offscreen device trace. Check the build and opt-in flags.');
  return {
    pin: enginePin, featureLevel: featureLevel ?? null, capabilitySkipped, smallSurface, targets, frameEnded, mainLoop, steadyWorker, destroyed, failure,
    ready: !failure && mainLoop && frameEnded && steadyWorker && destroyed,
  };
}

function readLog(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > limit) throw Error('Expected a regular engine log up to 32 MiB.');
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
  const [log, flag, ...extra] = process.argv.slice(2);
  if (!log || log.startsWith('-') || (flag && flag !== '--require-ready') || extra.length) {
    console.error('Usage: node harness/worker-offscreen.mjs ENGINE-LOG [--require-ready]');
    process.exitCode = 2;
  } else {
    try {
      const report = analyzeWorkerOffscreen(readLog(log));
      console.log(JSON.stringify(report, null, 2));
      if (flag && !report.ready) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
