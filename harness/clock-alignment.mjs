import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, createReadStream, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { entry, physicalDirectory, requireEvidence as check, runPaths } from './task-display-source.mjs';
import { prepareAlignedFollower, runAlignedEmissionProof, stageAlignedBasis } from './clock-alignment-emission.mjs';

const levels = ['l01_escape', 'l02_garbage'];
const epochPattern = /^\d{29}$/;
const leasePattern = /^[a-f0-9]{32}$/;
const sequencePattern = /^[1-9]\d{0,8}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/;
const states = new Set(['sample', 'exclusive-guard', 'actor-unavailable', 'actor-replaced', 'stock-guard', 'hazard-guard',
  'stale-basis', 'released', 'stock-reset', 'rate-override', 'guard-release', 'hazard-start', 'handed-off']);
const sampleWindowMs = 450;
const targetMs = 12_000;
const activeGateMs = 20_000;
const maxPhaseMs = 55_000;

export function writeClockAlignmentProgress(path, { workers, final, emissionBasis }, phase) {
  const snapshot = JSON.stringify({ phase, wallTime: new Date().toISOString(), workers, final, emissionBasis }, null, 2) + '\n';
  check(Buffer.byteLength(snapshot) <= 32 * 1024, 'Active wait progress exceeded its evidence bound');
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, snapshot, { flag: 'wx', flush: true });
    renameSync(temp, path);
  } finally {
    if (entry(temp)) unlinkSync(temp);
  }
}

export function decodeAlignmentReply(text, { epoch, lease, level, serial }) {
  if (typeof text !== 'string' || text.length > 256 || !text.endsWith('\nEND\n')) return;
  const fields = text.slice(0, -5).split(' ');
  const [version, e, l, m, n, state, calendar, rateText, elapsedText] = fields;
  if (fields.length !== 9 || version !== 'CLOCKALIGN1' || !epochPattern.test(e) || !leasePattern.test(l) ||
      e !== epoch || l !== lease || m !== level || !levels.includes(m) || !sequencePattern.test(n) ||
      Number(n) !== serial || !states.has(state) || !/^\d{1,3}\.\d{3}$/.test(rateText) ||
      !/^\d{1,9}$/.test(elapsedText)) return;
  const rate = Number(rateText), elapsedMs = Number(elapsedText);
  if (state !== 'sample') {
    if (calendar !== '-') return;
    return { level, epoch, serial, state, rate, elapsedMs };
  }
  if (rate !== 6 || elapsedMs !== 0 || !datePattern.test(calendar)) return;
  const gameMs = Date.parse(calendar + 'Z');
  if (!Number.isFinite(gameMs) || new Date(gameMs).toISOString() !== calendar + 'Z') return;
  return { level, epoch, serial, state, rate, elapsedMs, calendar, gameMs };
}

export function alignmentDecision(a, b, goalMs = targetMs) {
  if (a?.state !== 'sample' || b?.state !== 'sample' || a.epoch === b.epoch ||
      a.level === b.level || a.rate !== 6 || b.rate !== 6) return { state: 'unavailable' };
  if (![a, b].every(x => Number.isFinite(x.issued) && Number.isFinite(x.received) &&
    x.received >= x.issued && x.received - x.issued <= sampleWindowMs) ||
    Math.max(a.received, b.received) - Math.min(a.issued, b.issued) > sampleWindowMs)
    return { state: 'sample-window' };
  if (a.calendar.slice(0, 10) !== b.calendar.slice(0, 10)) return { state: 'calendar-day' };
  // The samples happened somewhere between publication and readback. Extrapolate
  // both at stock rate and retain the entire feasible signed difference interval.
  const raw = a.gameMs - b.gameMs;
  const minMs = Math.round(raw - 6 * (a.received - b.issued));
  const maxMs = Math.round(raw - 6 * (a.issued - b.received));
  const maxAbsMs = Math.max(Math.abs(minMs), Math.abs(maxMs));
  const result = { minMs, maxMs, maxAbsMs };
  if (maxAbsMs > maxPhaseMs) return { ...result, state: 'outside-subminute' };
  if (maxAbsMs <= goalMs) return { ...result, state: 'aligned' };
  if (minMs > goalMs / 2) return { ...result, state: 'pulse', leader: a.level, basis: a.serial };
  if (maxMs < -goalMs / 2) return { ...result, state: 'pulse', leader: b.level, basis: b.serial };
  return { ...result, state: 'sample-window' };
}

function read(file, limit, optional = false) {
  try {
    const stat = entry(file);
    if (!stat && optional) return;
    check(stat?.isFile() && stat.nlink === 1 && stat.size <= limit && (optional || stat.size > 0),
      'Expected a bounded private file ' + file);
    const value = readFileSync(file, 'utf8');
    check(value.length <= limit, 'Private file exceeded its bound');
    return value;
  } catch (error) {
    if (!optional || !['EACCES', 'EBUSY', 'ENOENT', 'EPERM'].includes(error.code)) throw error;
  }
}

async function checkpoint(prior, target, level) {
  const worker = physicalDirectory(join(prior, level));
  const lock = join(worker, '.zonem-host.lock');
  check(!entry(lock), 'The source clock worker must be stopped');
  const saves = physicalDirectory(join(physicalDirectory(join(worker, 'appdata')), 'zonem_saves'));
  const name = 'zonem-' + level + '.json', manifest = join(saves, name);
  const raw = read(manifest, 8192);
  const { version, level: map, stem, size, sha256, companion } = JSON.parse(raw);
  const stockSave = { version, level: map, stem, size, sha256, companion };
  check(version === 1 && map === level && new RegExp('^zonem_' + level + '_[a-f0-9]{32}$').test(stem ?? ''),
    'Invalid committed clock checkpoint');
  const dest = join(target, 'appdata', 'zonem_saves');
  mkdirSync(dest, { recursive: true });
  for (const [ext, record] of [['.scop', stockSave], ['.scoc', companion]]) {
    const file = join(saves, stem + ext), output = join(dest, stem + ext);
    const stat = entry(file);
    check(Number.isSafeInteger(record?.size) && record.size > 0 && record.size <= 512 * 1024 * 1024 &&
      /^[a-f0-9]{64}$/.test(record.sha256 ?? '') && stat?.isFile() && stat.nlink === 1 && stat.size === record.size,
      'Expected the exact native and Marshal pair for ' + level);
    copyFileSync(file, output, constants.COPYFILE_EXCL);
    const hash = createHash('sha256');
    for await (const buffer of createReadStream(output)) hash.update(buffer);
    check(hash.digest('hex') === record.sha256, 'Clock checkpoint digest mismatch for ' + level);
  }
  check(!entry(lock) && read(manifest, 8192) === raw, 'The input clock checkpoint changed during copy');
  writeFileSync(join(dest, name), JSON.stringify(stockSave) + '\n', { flag: 'wx' });
  return stem;
}

export async function runClockAlignment({ source, prior, root, live, seconds = 180, requireCorrection = false,
  emissionBasis = false, requireActive = false, eventSeconds = 600 }, {
  provision = provisionWorker, start = startWorker, pause = delay, now = () => performance.now(),
  notify = console.log, signal = new AbortController().signal,
} = {}) {
  check(live === true && source && prior && root, 'Use --live --source STOPPED_GAME --prior STOPPED_CLOCK_TRIAL --root NEW_DIRECTORY');
  check(Number.isInteger(seconds) && seconds >= 10 && seconds <= 600, 'Alignment duration must be 10 to 600 seconds');
  check(!requireActive || emissionBasis, 'Active follow requires --emission-basis');
  check(Number.isInteger(eventSeconds) && eventSeconds >= 1 && eventSeconds <= 14400, 'Event wait must be 1 to 14400 seconds');
  check(process.platform === 'win32' && process.env.ZONEM_SHOW_WORKER !== '1' &&
    entry(fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url)))?.isFile(),
    'Expected the existing Windows hidden-worker helper');
  const paths = runPaths({ source, training: prior, root });
  mkdirSync(paths.root, { mode: 0o700 });
  const report = { passed: false, phase: 'stage', workers: {}, pairs: [], pulses: [], shutdown: [] };
  const reportPath = join(paths.root, 'clock-alignment-report.json');
  const progressPath = join(paths.root, 'clock-alignment-progress.json');
  const slots = [];
  const epochs = new Set();
  const script = readFileSync(new URL('./clock-alignment.script', import.meta.url));
  const goalMs = requireActive ? 4000 : targetMs;
  let closeSourceOverlay, alignedFollower;
  if (emissionBasis) report.emissionBasis = { requireActive, eventSeconds, goalMs };

  function remember(list, value) {
    if (list.length >= 512) list.shift();
    list.push(value);
  }

  async function boot(slot) {
    const dir = join(slot.root, 'appdata', 'zonem'), scripts = join(slot.root, 'gamedata', 'scripts');
    mkdirSync(dir, { recursive: true });
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'zonem_clock_alignment.script'), script, { flag: 'wx' });
    slot.worker = await start(slot.root, { level: slot.level, persist: true, workerClock: 'off',
      authorizeBoot({ level, epoch }) {
        if (level !== slot.level || typeof epoch !== 'string' || !epochPattern.test(epoch) || slot.epoch || epochs.has(epoch)) return false;
        if (slot.authorize && !slot.authorize({ level, epoch })) return false;
        slot.epoch = epoch;
        epochs.add(epoch);
        writeFileSync(join(dir, 'clock-alignment.flag'), `CLOCKALIGN1 ${epoch} ${slot.lease} ${level}\n`, { flag: 'wx' });
        return true;
      } });
    check(slot.epoch && slot.worker.dir === dir && read(join(dir, 'worker-epoch.txt'), 30) === slot.epoch + '\n',
      'Clock probe did not bind the authorized worker');
    report.workers[slot.level] = { checkpoint: slot.checkpoint, epoch: slot.epoch };
  }

  function request(slot, command, basis) {
    signal.throwIfAborted();
    check(!slot.pending, 'A clock request is already pending for ' + slot.level);
    const serial = ++slot.serial;
    const path = join(slot.worker.dir, 'clock-alignment-request.txt');
    const issued = now();
    writeFileSync(path + '.tmp', `CLOCKALIGN1 ${slot.epoch} ${slot.lease} ${serial} ${command} ${basis}\n`, { flag: 'wx' });
    renameSync(path + '.tmp', path);
    slot.pending = { serial, issued, command };
    return slot.pending;
  }

  async function reply(slot, record, timeout, abort) {
    const deadline = now() + timeout;
    do {
      abort?.throwIfAborted();
      const { worker } = slot;
      check(worker.child.exitCode === null && worker.child.signalCode === null &&
        !read(join(worker.dir, 'worker-error.txt'), 4096, true), 'Clock worker exited or reported an error');
      const value = decodeAlignmentReply(read(join(worker.dir, 'clock-alignment-reply.txt'), 256, true),
        { ...slot, serial: record.serial });
      if (value) {
        slot.pending = null;
        return { ...value, issued: record.issued, received: now() };
      }
      await pause(20, undefined, { signal: abort });
    } while (now() < deadline);
    if (record.command === 'sample') slot.pending = null;
  }

  function checkWorkers() {
    for (const { worker, level } of slots) {
      check(worker.child.exitCode === null && worker.child.signalCode === null &&
        !read(join(worker.dir, 'worker-error.txt'), 4096, true), 'Native worker unavailable on ' + level);
    }
  }

  try {
    for (const level of levels) {
      const slot = { level, root: provision(paths.source, join(paths.root, level)), lease: randomUUID().replaceAll('-', ''), serial: 0 };
      slots.push(slot);
    }
    report.phase = 'boot';
    signal.throwIfAborted();
    const [sourceWorker, followerWorker] = slots;
    if (emissionBasis) {
      closeSourceOverlay = stageAlignedBasis(sourceWorker, followerWorker);
      const followerCheckpointStage = join(paths.root, 'follower-checkpoint-stage');
      sourceWorker.checkpoint = await checkpoint(paths.training, sourceWorker.root, sourceWorker.level);
      followerWorker.checkpoint = await checkpoint(paths.training, followerCheckpointStage, followerWorker.level);
      await boot(sourceWorker);
      alignedFollower = prepareAlignedFollower(followerWorker, sourceWorker);
      followerWorker.authorize = alignedFollower.authorize;
      renameSync(join(followerCheckpointStage, 'appdata'), join(followerWorker.root, 'appdata'));
      rmdirSync(followerCheckpointStage);
      await boot(followerWorker);
    } else {
      for (const slot of slots) slot.checkpoint = await checkpoint(paths.training, slot.root, slot.level);
      const started = await Promise.allSettled(slots.map(boot));
      const failure = started.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
    report.phase = 'compare';
    notify('Measuring the two restored native calendars at the stock rate.');
    const deadline = now() + seconds * 1000;
    let aligned = 0, baseline, changed = false, settledPair;
    while (now() < deadline) {
      const pending = slots.map(slot => request(slot, 'sample', 0));
      const pair = await Promise.all(slots.map((slot, i) => reply(slot, pending[i], sampleWindowMs, signal)));
      const decision = alignmentDecision(...pair, goalMs);
      remember(report.pairs, { decision, pair });
      if (['outside-subminute', 'calendar-day'].includes(decision.state)) throw Error('Clock proof refused ' + decision.state);
      if (!baseline && ['pulse', 'aligned'].includes(decision.state)) {
        report.baseline = baseline = decision;
        check(!requireCorrection || baseline.minMs > activeGateMs || baseline.maxMs < -activeGateMs,
          'Baseline does not prove a lead outside the existing 20-second emission gate');
      }
      if (decision.state === 'aligned') {
        aligned++;
        if (aligned >= 3) {
          check(!requireCorrection || changed, 'Workers were already aligned without a pulse');
          report.final = decision;
          settledPair = pair;
          break;
        }
        await pause(1000, undefined, { signal });
        continue;
      }
      aligned = 0;
      if (decision.state !== 'pulse') {
        await pause(200, undefined, { signal });
        continue;
      }
      const leader = slots.find(slot => slot.level === decision.leader);
      const completed = await reply(leader, request(leader, 'pulse', decision.basis), 1700, signal);
      check(completed, 'No native release receipt for ' + leader.level);
      remember(report.pulses, completed);
      if (['released', 'stock-reset'].includes(completed.state)) {
        check(completed.rate === 6 && completed.elapsedMs <= 1000, 'Clock pulse did not cleanly return to stock rate');
        if (completed.elapsedMs > 0) changed = true;
      } else if (completed.state !== 'stale-basis') {
        throw Error('Clock pulse yielded to ' + completed.state);
      }
      await pause(125, undefined, { signal });
    }
    check(settledPair, 'Paired native samples did not sustain the ' + goalMs / 1000 + '-second target');
    if (emissionBasis) {
      report.phase = 'emission-handoff';
      const handoffs = slots.map((slot, i) => request(slot, 'handoff', settledPair[i].serial));
      const [sourceReceipt, followerReceipt] = await Promise.all(slots.map((slot, i) => reply(slot, handoffs[i], 1500, signal)));
      report.emissionBasis.handoff = { sourceReceipt, followerReceipt };
      report.phase = 'emission-basis';
      notify('Alignment released both native clocks. Checking the stock emission follower on the same boots.');
      await runAlignedEmissionProof(sourceWorker, followerWorker,
        () => alignedFollower.activate({ sourceReceipt, followerReceipt }), {
        requireActive, eventSeconds, report: report.emissionBasis,
      }, { checkWorkers, pause, now, signal, checkpoint: phase => writeClockAlignmentProgress(progressPath, report, phase) });
    }
    report.phase = 'complete';
    report.passed = true;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    for (const slot of slots) {
      if (!slot.worker) continue;
      const outcome = { level: slot.level };
      try {
        if (slot.pending?.command === 'pulse') {
          const drained = await reply(slot, slot.pending, 2200);
          outcome.drained = drained?.state ?? 'unverified';
          if (!drained || drained.rate !== 6) report.passed = false;
        }
      } catch (error) { outcome.drainError = error.message; report.passed = false; }
      try {
        await slot.worker.stop();
        outcome.code = slot.worker.child.exitCode;
        outcome.signal = slot.worker.child.signalCode;
        outcome.lockReleased = !entry(join(slot.root, '.zonem-host.lock'));
        check(outcome.code === 0 && outcome.signal === null && outcome.lockReleased, 'Clock worker did not stop cleanly');
      } catch (error) {
        outcome.error = error.message;
        report.error ??= error.message;
        report.passed = false;
      }
      report.shutdown.push(outcome);
    }
    for (const clean of [alignedFollower?.close, closeSourceOverlay]) {
      try { clean?.(); }
      catch (error) {
        report.error ??= error.message;
        report.passed = false;
      }
    }
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    notify('Report ' + basename(reportPath) + ' in ' + paths.root);
  }
  check(report.passed, report.error ?? 'Clock worker shutdown proof failed');
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, prior: { type: 'string' },
    root: { type: 'string' }, seconds: { type: 'string' }, 'require-correction': { type: 'boolean' },
    'emission-basis': { type: 'boolean' }, 'require-active': { type: 'boolean' }, 'event-seconds': { type: 'string' } } });
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error('Clock alignment interrupted'));
  process.on('SIGINT', interrupt);
  try {
    await runClockAlignment({ ...values, seconds: values.seconds === undefined ? 180 : Number(values.seconds),
      requireCorrection: values['require-correction'] === true, emissionBasis: values['emission-basis'] === true,
      requireActive: values['require-active'] === true,
      eventSeconds: values['event-seconds'] === undefined ? 600 : Number(values['event-seconds']) }, { signal: controller.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { process.off('SIGINT', interrupt); }
}
