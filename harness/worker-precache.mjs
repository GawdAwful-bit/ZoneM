import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker } from '../native/worker-precache.mjs';
import { enginePin } from '../native/worker-mode.mjs';

const maxLogBytes = 64 * 1024 * 1024;
const steady = '* ZoneM worker: steady-state scene drawing and presentation disabled';
const timestamp = /^(\*\s*)?\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/;
const unsigned = (text) => /^(?:0|[1-9][0-9]{0,9})$/.test(text) && Number(text) <= 0xffffffff;

export function analyzeWorkerPrecache(text) {
  if (typeof text !== 'string' || text.length > maxLogBytes) throw Error('Invalid worker precache log size.');
  const plans = [];
  let mode;
  let plan;
  let steadyReached = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(timestamp, (_match, mark) => mark ? '* ' : '');
    if (line === steady) {
      if (!plan || steadyReached) throw Error('Unexpected steady-worker marker in precache log.');
      steadyReached = true;
    }
    if (line !== marker && !line.startsWith(marker + ' ')) continue;
    const [, pin, recordMode, event, ...fields] = line.split(' ');
    if (pin !== enginePin || !['control', 'bypass'].includes(recordMode) || (mode && mode !== recordMode) ||
        !['plan', 'device', 'cpu'].includes(event) || fields.length !== 4 || !fields.every(unsigned))
      throw Error('Invalid worker precache record.');
    mode = recordMode;
    const [id, frame, before, after] = fields.map(Number);
    if (event === 'plan') {
      if (id !== plans.length + 1 || before !== (plan?.remaining ?? 0) || plans.length >= 5000)
        throw Error('Discontinuous worker precache plan.');
      if (plan?.remaining) plan.replaced = true;
      plan = { id, requested: after, remaining: after, device: 0, cpu: 0, lastFrame: frame, replaced: false };
      plans.push(plan);
      continue;
    }
    if (!plan || id !== plan.id || frame < plan.lastFrame || !before || before !== plan.remaining || after !== before - 1)
      throw Error('Discontinuous worker precache countdown.');
    if (event === 'cpu' && (mode !== 'bypass' || !plan.device || after === 0 || frame <= plan.lastFrame))
      throw Error('CPU precache tick outside the allowed middle frames.');
    plan[event]++;
    plan.lastFrame = frame;
    plan.remaining = after;
  }
  if (!mode) throw Error('No worker precache records. Check the build and worker opt-in flags.');
  return { pin: enginePin, mode, steadyReached, plans };
}

export function compareWorkerPrecacheLogs(controlLog, bypassLog) {
  const control = analyzeWorkerPrecache(controlLog);
  const bypass = analyzeWorkerPrecache(bypassLog);
  if (control.mode !== 'control' || bypass.mode !== 'bypass') throw Error('Supply control and bypass logs in that order.');
  const completedControl = new Set(control.plans.filter(({ remaining }) => !remaining).map(({ requested }) => requested));
  const compared = bypass.plans.filter(({ requested, remaining, cpu }) => !remaining && cpu > 0 && completedControl.has(requested));
  return {
    verified: control.steadyReached && bypass.steadyReached && compared.length > 0,
    comparedPlans: compared.map(({ id, requested, device, cpu }) => ({ id, requested, device, cpu })),
    bypassedDeviceTicks: compared.reduce((total, { cpu }) => total + cpu, 0),
    control, bypass,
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
    console.error('Usage: node harness/worker-precache.mjs CONTROL-LOG BYPASS-LOG [--require-verified]');
    process.exitCode = 2;
  } else {
    try {
      const report = compareWorkerPrecacheLogs(readLog(control), readLog(bypass));
      console.log(JSON.stringify(report, null, 2));
      if (flag && !report.verified) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
