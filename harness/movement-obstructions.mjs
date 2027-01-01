import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { findObstructionCourses, loadObstructionGeometry, obstructionTrials } from './movement-obstructions-plan.mjs';
import { encodeObstructionTrials, parseObstructionTrace, replayObstructionTrial } from './movement-obstructions-trace.mjs';

const limit = 192 * 1024;
const mailbox = (dir, name) => join(dir, `movement-obstructions-${name}.txt`);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function readTrace(path, max = limit) {
  try {
    const stat = entry(path);
    if (!stat) return;
    if (!stat.isFile() || stat.size > max) throw Error(`Invalid or oversized obstruction trace at ${path}`);
    const text = readFileSync(path, 'utf8');
    if (text.length > max) throw Error('Obstruction trace exceeded its size limit');
    return text;
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
  }
}

async function observe(host, tag, plan, signal, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error('Native worker exited before completing the movement trials');
    const error = readTrace(mailbox(host.dir, 'error'), 512);
    if (entry(join(host.dir, 'worker-error.txt')) || error?.startsWith(tag + ' ')) {
      throw Error(error?.slice(tag.length + 1).trim() ?? 'Native worker reported an error');
    }
    const trace = readTrace(mailbox(host.dir, 'trace'));
    if (trace?.endsWith('\nEND\n')) {
      const trials = parseObstructionTrace(trace, tag, plan);
      if (!trials) throw Error('Malformed or incomplete completed native movement trace');
      return trials;
    }
    await delay(100, undefined, { signal });
  }
  throw Error('Timed out waiting for native movement trials');
}

function verify(trials, geometry) {
  const results = trials.map((trial) => replayObstructionTrial(trial, geometry));
  return { ok: results.every(({ passed }) => passed), results };
}

async function runLive({ source, work, timeoutMs, trials, courses, geometry }) {
  source = realpathSync(source);
  const requested = resolve(work);
  const output = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const child = relative(source, output);
  if (!child || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`))) {
    throw Error('Place the new movement trial folder outside the source game');
  }
  mkdirSync(output);
  const report = { version: 1, ok: false, courses, trials };
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Movement trials interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const tag = randomBytes(16).toString('hex');
  let worker, host;
  try {
    worker = provisionWorker(source, join(output, 'worker'));
    const scripts = join(worker, 'gamedata', 'scripts'), dir = join(worker, 'appdata', 'zonem');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(dir, { recursive: true });
    copyFileSync(fileURLToPath(new URL('./movement-obstructions.script', import.meta.url)),
      join(scripts, 'zonem_movement_obstructions.script'), constants.COPYFILE_EXCL);
    writeFileSync(mailbox(dir, 'plan'), encodeObstructionTrials(tag, trials), { flag: 'wx' });
    controller.signal.throwIfAborted();
    host = await startWorker(worker, { persist: false });
    report.pid = host.child.pid;
    report.trace = mailbox(host.dir, 'trace');
    Object.assign(report, verify(await observe(host, tag, trials, controller.signal, timeoutMs), geometry));
  } catch (error) {
    report.error = error.message;
  } finally {
    if (host) {
      try { writeFileSync(mailbox(host.dir, 'quit'), tag + '\n', { flag: 'wx' }); }
      catch (error) { report.probeQuitError = error.message; }
      try {
        await host.stop();
        report.stop = { code: host.child.exitCode, signal: host.child.signalCode, lockReleased: !entry(join(worker, '.zonem-host.lock')) };
        if (report.stop.code !== 0 || report.stop.signal || !report.stop.lockReleased) throw Error('Unclean native worker shutdown');
      } catch (error) {
        report.ok = false;
        report.stopError = error.message;
      }
    }
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(join(output, 'report.json'));
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values } = parseArgs({ options: {
      live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' }, trace: { type: 'string' },
      repeat: { type: 'string', default: '3' }, 'timeout-ms': { type: 'string', default: '180000' },
      geometry: { type: 'string', default: join(local, 'geometry13', 'stock-surface', 'levels', 'l01_escape') },
    } });
    const timeoutMs = Number(values['timeout-ms']);
    if (values.live && (!values.source || !values.work || values.trace || !Number.isInteger(timeoutMs) || timeoutMs < 10000 || timeoutMs > 360000)) {
      throw Error('Live mode requires --source GAME, --work NEW_DIR and a timeout between 10000 and 360000 ms');
    }
    const geometry = loadObstructionGeometry(values.geometry);
    const courses = findObstructionCourses(geometry);
    const trials = obstructionTrials(courses, Number(values.repeat));
    if (values.live) await runLive({ source: values.source, work: values.work, timeoutMs, trials, courses, geometry });
    else if (values.trace) {
      const text = readTrace(values.trace);
      const tag = /^movement-obstructions-v1 ([a-f0-9]{32})\n/.exec(text ?? '')?.[1];
      const observed = parseObstructionTrace(text, tag, trials);
      if (!observed) throw Error('Trace does not match the stock obstruction plan or repeat count');
      const report = verify(observed, geometry);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    } else console.log(JSON.stringify({ courses, trials }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
