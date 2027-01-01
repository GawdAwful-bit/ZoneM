import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marker } from '../native/worker-load-draw.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { analyzeWorkerOffscreen } from './worker-offscreen.mjs';

const limit = 32 * 1024 * 1024;
const uint = word => /^\d{1,10}$/.test(word) && Number(word) <= 0xffffffff;

export function readWorkerLoadDraw(log, expectedMode) {
  if (!['control', 'skip'].includes(expectedMode)) throw Error('Expected an offscreen load draw trace mode');
  const offscreen = analyzeWorkerOffscreen(log);
  if (!offscreen.ready) throw Error('Expected offscreen startup, ready simulation and graceful teardown');
  let pid;
  const plans = [];
  for (const line of log.split(/\r?\n/)) {
    const offset = line.indexOf(`${marker} `);
    if (offset < 0) continue;
    const [, pin, process, mode, ...values] = line.slice(offset).trimEnd().split(' ');
    if (pin !== enginePin || !uint(process) || Number(process) === 0 || mode !== expectedMode ||
        values.length !== 7 || !values.every(uint) || pid !== undefined && pid !== Number(process))
      throw Error('Invalid or mixed load draw trace');
    pid = Number(process);
    const [plan, calls, submitted, declined, skipped, eligibleSubmitted, precacheProtected] = values.map(Number);
    if (plan !== plans.length + 1 || calls !== submitted + declined + skipped || eligibleSubmitted > submitted ||
        precacheProtected > calls - eligibleSubmitted - skipped || (mode === 'control' && skipped !== 0) ||
        (mode === 'skip' && (eligibleSubmitted > 1 || (skipped > 0 && eligibleSubmitted !== 1))))
      throw Error('Inconsistent load draw counters or missing initial device frame');
    plans.push({ calls, submitted, declined, skipped, eligibleSubmitted, precacheProtected });
  }
  if (!plans.length) throw Error('No completed load draw plan');
  return { pid, plans, featureLevel: offscreen.featureLevel, target: offscreen.targets[0] };
}

export function compareWorkerLoadDraw(controlLog, skipLog) {
  const control = readWorkerLoadDraw(controlLog, 'control');
  const skip = readWorkerLoadDraw(skipLog, 'skip');
  if (control.pid === skip.pid || control.featureLevel !== skip.featureLevel ||
      control.target.width !== skip.target.width || control.target.height !== skip.target.height ||
      control.plans.length !== skip.plans.length) throw Error('Expected independent offscreen runs with matching target size and load plans');
  const measured = skip.plans.some((plan, index) => plan.skipped > 0 && control.plans[index].eligibleSubmitted > 1);
  if (!measured) throw Error('No corresponding repeated device frames were bypassed');
  return { control, skip, bypassedDeviceAttempts: skip.plans.reduce((total, plan) => total + plan.skipped, 0) };
}

function readLog(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > limit) throw Error('Expected a closed engine log up to 32 MiB');
  return readFileSync(file, 'utf8');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [control, skip, ...extra] = process.argv.slice(2);
    if (!control || !skip || extra.length) throw Error('Usage: node harness/worker-load-draw.mjs CONTROL_LOG SKIP_LOG');
    console.log(JSON.stringify(compareWorkerLoadDraw(readLog(control), readLog(skip)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
