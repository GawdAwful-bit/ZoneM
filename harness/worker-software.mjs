import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker } from '../native/worker-software.mjs';
import { enginePin } from '../native/worker-mode.mjs';

const maxLogBytes = 64 * 1024 * 1024;
const timestamp = /^(\*\s*)?\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/;
const main = '* [x-ray]: Starting Main Loop';
const steady = '* ZoneM worker: steady-state scene drawing and presentation disabled';
const stages = ['capability-request', 'adapter', 'device-request', 'device-created', 'chain-created', 'failure'];

export function analyzeWorkerSoftware(text) {
  if (typeof text !== 'string' || text.length > maxLogBytes) throw Error('Invalid worker software log size.');
  const events = new Map();
  let mode;
  let mainLoopReached = false;
  let steadyWorkerReached = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(timestamp, (_match, mark) => mark ? '* ' : '');
    if (line === main) {
      if (!events.has('chain-created') || mainLoopReached) throw Error('Unexpected worker startup marker.');
      mainLoopReached = true;
    } else if (line === steady) {
      if (!mainLoopReached || steadyWorkerReached) throw Error('Unexpected steady worker marker.');
      steadyWorkerReached = true;
    }
    if (line !== marker && !line.startsWith(marker + ' ')) continue;
    const [, pin, kind, event, value, extra, ...rest] = line.split(' ');
    if (pin !== enginePin || !['control', 'warp'].includes(kind) || (mode && mode !== kind) ||
        !stages.includes(event) || events.has(event) || rest.length || (mainLoopReached && event !== 'failure') || events.has('failure'))
      throw Error('Invalid or mixed worker software trace.');
    mode = kind;
    const warp = mode === 'warp';
    const valid = {
      'capability-request': value === (warp ? 'warp-driver' : 'default-hardware') && extra === undefined,
      adapter: warp && value === 'software' && extra === 'no-output' && !events.has('device-request'),
      'device-request': value === (warp ? 'adapter-unknown' : 'default-hardware') && extra === undefined &&
        (!warp || events.has('adapter')),
      'device-created': (warp ? value === 'software' : ['software', 'hardware', 'unknown'].includes(value)) &&
        /^[A-F0-9]{4}$/.test(extra ?? '') && events.has('device-request'),
      'chain-created': (warp ? value === 'windowed' : ['windowed', 'fullscreen'].includes(value)) &&
        extra === undefined && events.has('device-created'),
      failure: warp && /^[a-z0-9-]{1,40}$/.test(value ?? '') && /^[A-F0-9]{8}$/.test(extra ?? ''),
    };
    if (!valid[event] || (event === 'capability-request' && events.size)) throw Error(`Invalid worker software stage: ${event}.`);
    events.set(event, { value, ...(extra && { extra }) });
  }
  if (!mode) throw Error('No worker software trace. Check the build and worker opt-in flags.');
  const device = events.get('device-created');
  const failure = events.get('failure');
  return {
    pin: enginePin, mode, ready: !failure && !!device && mainLoopReached && steadyWorkerReached &&
      device.value === (mode === 'warp' ? 'software' : 'hardware'),
    capabilityRequest: events.get('capability-request')?.value ?? null,
    adapter: device?.value ?? null, featureLevel: device?.extra ?? null,
    chain: events.get('chain-created')?.value ?? null, mainLoopReached, steadyWorkerReached,
    failure: failure ? { stage: failure.value, hresult: failure.extra } : null,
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
  const [log, flag, ...extra] = process.argv.slice(2);
  if (!log || log.startsWith('-') || (flag && flag !== '--require-ready') || extra.length) {
    console.error('Usage: node harness/worker-software.mjs ENGINE-LOG [--require-ready]');
    process.exitCode = 2;
  } else {
    try {
      const report = analyzeWorkerSoftware(readLog(log));
      console.log(JSON.stringify(report, null, 2));
      if (flag && !report.ready) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
