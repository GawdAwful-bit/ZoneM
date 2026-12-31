import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { renderProgressionProbe, verifyProgression } from './progression-probe.mjs';

const usage = 'Usage: node harness/progression-worker.mjs <source Game> <new worker directory> --live';
const stockScript = new URL('../.local/unpacker/scripts/scripts/itms_manager.script', import.meta.url);
const driverScript = new URL('./progression-worker.script', import.meta.url);
const stockHash = '30f51860c33c1a4baf557a8dc3fe9b334b281552d5aba9a3000e853bb7d01cfd';
const autosave = '\texec_console_cmd("save " .. user_name() .. " - autosave")\n\tprintf("- Autosaved new game")';
const armFile = 'progression-worker-arm.txt';
const resultFile = 'progression-worker-result.txt';
const logLimit = 32 * 1024 * 1024;

export function withoutStartupAutosave(stock) {
  const source = Buffer.from(stock).toString('latin1').replaceAll('\r\n', '\n');
  if (createHash('sha256').update(source, 'latin1').digest('hex') !== stockHash ||
      source.split(autosave).length !== 2)
    throw Error('Expected pinned Anomaly 1.5.3 itms_manager.script with one startup autosave');
  return Buffer.from(source.replace(autosave, '\t-- Disposable progression worker skips the startup autosave.'), 'latin1');
}

export function renderProgressionWorker(run) {
  if (!/^[a-f0-9]{32}$/.test(run)) throw Error('Invalid progression run ID');
  return readFileSync(driverScript, 'utf8').replace('__PROGRESSION_RUN__', run);
}

function optionalSmallFile(path) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 4096) throw Error(`Invalid worker mailbox ${path}`);
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
  }
}

async function waitForAcceptance(host, run, timeoutMs, signal) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null)
      throw Error('Native progression worker exited before acceptance');
    if (optionalSmallFile(join(host.dir, 'worker-error.txt')))
      throw Error('Native worker reported an error. Check worker-error.txt in the disposable copy.');
    const result = optionalSmallFile(join(host.dir, resultFile));
    if (result?.endsWith('\n')) {
      if (result !== `${run} accepted\n`) throw Error(`Unexpected progression worker receipt: ${result.trim()}`);
      return;
    }
    await delay(50, undefined, { signal });
  }
  throw Error('Timed out waiting for Fanatic training acceptance');
}

function verifyLogs(root, run) {
  const directory = join(root, 'appdata', 'logs');
  const logs = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile() && /\.log$/i.test(entry.name));
  if (logs.length !== 1) throw Error('Expected one native engine log from the fresh worker');
  const path = join(directory, logs[0].name);
  if (lstatSync(path).size > logLimit) throw Error('Native worker log exceeds the progression size limit');
  const text = readFileSync(path, 'utf8');
  const result = verifyProgression(text, run);
  const folder = join(root, 'appdata', 'zonem_saves');
  const files = readdirSync(folder);
  // fake_start changes level during stock startup. Monolith serializes and
  // reloads a private pair before the first Cordon observation.
  if (files.length) {
    const names = ['player - autosave.scop', 'player - autosave.scoc'];
    const writes = [...text.matchAll(/^\* Game .* is successfully saved to file .*$/gmi)];
    const loads = [...text.matchAll(/^\* Game .* is successfully loaded from file .*$/gmi)];
    const baseline = text.indexOf('ZONEM_PROGRESSION_V1 '+run+' 1 1 l01_escape missing ');
    if (files.length !== 2 || !names.every(n => files.includes(n) && lstatSync(join(folder,n)).isFile()) ||
        writes.length !== 1 || loads.length !== 1 || ![writes[0],loads[0]].every(m => /[\\/]player - autosave\.scop'/i.test(m[0])) ||
        !(writes[0].index < loads[0].index && loads[0].index < baseline))
      throw Error('Unexpected native save in the disposable worker');
    for (const name of names) unlinkSync(join(folder, name));
  }
  return { log: path, ...result, startupTransfers: files.length ? 1 : 0 };
}

export async function runProgressionWorker({ source, destination, live }, {
  provision = provisionWorker, start = startWorker, timeoutMs = 90_000, signal,
} = {}) {
  if (live !== true || !source || !destination) throw Error(usage);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw Error('Invalid progression worker timeout');
  signal?.throwIfAborted();
  const requested = resolve(destination);
  const root = join(realpathSync(dirname(requested)), basename(requested));
  if (lstatSync(root, { throwIfNoEntry: false })) throw Error('Choose a new disposable worker directory');

  const run = randomUUID().replaceAll('-', '');
  const noSave = withoutStartupAutosave(readFileSync(stockScript));
  const worker = provision(source, root);
  const scripts = join(worker, 'gamedata', 'scripts');
  const mailbox = join(worker, 'appdata', 'zonem');
  const additions = [
    [join(scripts, 'zonem_progression_probe.script'), renderProgressionProbe(run)],
    [join(scripts, 'zonem_progression_worker.script'), renderProgressionWorker(run)],
    [join(scripts, 'itms_manager.script'), noSave],
    [join(mailbox, armFile), run + '\n'],
  ];
  const created = [];
  let host, failure;
  try {
    mkdirSync(scripts, { recursive: true });
    mkdirSync(mailbox, { recursive: true });
    for (const [path, contents] of additions) {
      writeFileSync(path, contents, { flag: 'wx' });
      created.push(path);
    }
    signal?.throwIfAborted();
    host = await start(worker, { level: 'l01_escape', persist: false });
    await waitForAcceptance(host, run, timeoutMs, signal);
  } catch (error) {
    failure = error;
  }
  const fail = (error) => { failure = failure ? new AggregateError([failure, error], 'Progression worker or cleanup failed') : error; };
  try {
    await host?.stop();
    if (host && (host.child.exitCode !== 0 || host.child.signalCode !== null ||
        lstatSync(join(worker, '.zonem-host.lock'), { throwIfNoEntry: false })))
      throw Error('Expected a clean default no-save worker shutdown');
  } catch (error) { fail(error); }
  if (!host || host.child.exitCode !== null || host.child.signalCode !== null) {
    for (const path of created.reverse()) {
      try { unlinkSync(path); } catch (error) { fail(error); }
    }
  }
  if (failure) throw Error(`Progression failed. Disposable evidence: ${worker}`, { cause: failure });
  const verified = verifyLogs(worker, run);
  return { worker, ...verified, cleanExit: true, saves: readdirSync(join(worker, 'appdata', 'zonem_saves')).length };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { live: { type: 'boolean' } }, allowPositionals: true });
  if (positionals.length !== 2 || !values.live) throw Error(usage);
  if (process.platform !== 'win32') throw Error('Native progression worker requires Windows');
  const signal = new AbortController();
  const cancel = () => signal.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    console.log(JSON.stringify(await runProgressionWorker({ source: positionals[0], destination: positionals[1], live: true },
      { signal: signal.signal }), null, 2));
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
