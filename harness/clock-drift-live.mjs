import { randomBytes } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, constants } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { createZones } from '../src/zones.mjs';
import { clockSample } from './worker-clock.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const levels = [cordon, garbage];
const helper = new URL('../dedicated/WorkerWindow.exe', import.meta.url);
const observer = new URL('./clock-drift-live.script', import.meta.url);
const period = 2000, historyLimit = 48, pendingLimit = 24;
const weatherPattern = /^(?:w_clear1|w_clear2|w_partly1|w_cloudy1)$/;
const epochPattern = /^[0-9]{29}$/;
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const alive = (worker) => worker.child.exitCode === null && worker.child.signalCode === null;
const finiteDistance = (value) => typeof value === 'number' && Number.isFinite(value);

function requireEvidence(condition, message) {
  if (!condition) throw Error(message);
}

function requireHiddenWorker() {
  requireEvidence(process.platform === 'win32' && entry(fileURLToPath(helper))?.isFile() && process.env.ZONEM_SHOW_WORKER !== '1',
    'The native trial requires Windows with the existing hidden worker helper enabled');
}

function pushBounded(list, value, limit = historyLimit) {
  if (list.length === limit) list.shift();
  list.push(value);
}

function read(path, limit = 128) {
  try {
    const stat = entry(path);
    if (!stat?.isFile() || stat.size > limit) return;
    const text = readFileSync(path, 'utf8');
    if (Buffer.byteLength(text) <= limit) return text;
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

export function minuteDrift(target, actual) {
  return (target - actual + 2160) % 1440 - 720;
}

export function parseClockTarget(text) {
  const match = /^([0-9]{29}) ([1-9][0-9]*) (0|[1-9][0-9]{0,3}) ([a-z0-9_]+)\n$/.exec(text ?? '');
  if (!match) return;
  const [, epoch, serial, minute, weather] = match;
  if (Number.isSafeInteger(+serial) && +minute < 1440 && weatherPattern.test(weather))
    return { epoch, serial: +serial, minute: +minute, weather };
}

export function parseClockObservation(text, epoch, level) {
  const match = /^clock-drift-v1 ([0-9]{29}) (l01_escape|l02_garbage) ([1-9][0-9]*) (0|[1-9][0-9]*) (0|[1-9][0-9]{0,3}) ([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?) (-|[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3})\nEND\n$/i.exec(text ?? '');
  if (!match || match[1] !== epoch || match[2] !== level) return;
  const [, , , sequence, nativeMs, minute, factor, date] = match;
  if (![+sequence, +nativeMs].every(Number.isSafeInteger) || +minute >= 1440 || !finiteDistance(+factor)) return;
  const calendar = date === '-' ? null : Date.parse(date + 'Z');
  if (date !== '-' && (!finiteDistance(calendar) || new Date(calendar).toISOString() !== date + 'Z')) return;
  return { epoch, level, sequence: +sequence, nativeMs: +nativeMs, minute: +minute, factor: +factor, date: date === '-' ? null : date };
}

function range() { return { count: 0, min: null, max: null, maxAbs: null }; }
function recordRange(record, value) {
  record.min = record.count ? Math.min(record.min, value) : value;
  record.max = record.count ? Math.max(record.max, value) : value;
  record.maxAbs = Math.max(Math.abs(record.min), Math.abs(record.max));
  record.count++;
}

export function createDriftMeasurements() {
  const phases = {}, recent = [], pendingPairs = new Map();
  let phase;
  function setPhase(name, now) {
    if (phase) phase.endedMs = now;
    phase = phases[name] = { startedMs: now, worldTicks: 0, worldAdvance: 0, cadenceMs: range(),
      levels: Object.fromEntries(levels.map((level) => [level, { sent: 0, before: range(), after: range(), actions: {}, weatherMismatch: 0 }])),
      pair: range(), dates: { same: 0, different: 0, unavailable: 0 } };
  }
  function tick(now, minute) {
    if (phase.worldTicks) {
      recordRange(phase.cadenceMs, now - phase.lastTickMs);
      phase.worldAdvance += minuteDrift(minute, phase.lastTargetMinute);
    } else phase.firstTargetMinute = minute;
    phase.worldTicks++;
    phase.lastTickMs = now;
    phase.lastTargetMinute = minute;
    return phase;
  }
  function sent(target) { target.phase.levels[target.level].sent++; }
  function accept(target, sample, observation, now) {
    const stats = target.phase.levels[target.level];
    recordRange(stats.before, sample.gap);
    recordRange(stats.after, minuteDrift(target.minute, sample.after));
    stats.actions[sample.action] = (stats.actions[sample.action] ?? 0) + 1;
    if (sample.weather !== target.weather) stats.weatherMismatch++;
    const receipt = { level: target.level, epoch: target.epoch, tick: target.tick, atMs: now,
      target: { minute: target.minute, weather: target.weather }, sample, observation };
    pushBounded(recent, receipt);
    let pair = pendingPairs.get(target.tick);
    if (!pair) {
      if (pendingPairs.size === pendingLimit) pendingPairs.delete(pendingPairs.keys().next().value);
      pendingPairs.set(target.tick, pair = new Map());
    }
    pair.set(target.level, receipt);
    if (pair.size !== 2) return;
    const left = pair.get(cordon), right = pair.get(garbage);
    pendingPairs.delete(target.tick);
    recordRange(target.phase.pair, minuteDrift(left.sample.after, right.sample.after));
    const l = left.observation, r = right.observation;
    if (!l?.date || !r?.date || Math.abs(l.atMs - r.atMs) > 2500) target.phase.dates.unavailable++;
    else if (l.date.slice(0, 10) === r.date.slice(0, 10)) target.phase.dates.same++;
    else {
      target.phase.dates.different++;
      target.phase.firstDateDifference ??= { tick: target.tick, cordon: l.date, garbage: r.date };
    }
  }
  return { phases, recent, setPhase, tick, sent, accept, finish(now) { if (phase) phase.endedMs = now; } };
}

// Only this import sees the inert listener. The production tick, store and
// zone adapter run verbatim. No sockets are opened and no profile is loaded.
async function loadClockServerWithoutListener() {
  const url = new URL('../src/server.mjs?clock-drift-no-listener', import.meta.url).href;
  const stub = 'import { EventEmitter } from "node:events"; export default { createServer() {' +
    'return Object.assign(new EventEmitter(), { listen() { queueMicrotask(() => this.emit("listening")); },' +
    'address() { return {port:0}; }, close(callback) { queueMicrotask(callback); } }); } };';
  let intercepted = false;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === url && specifier === 'node:net') {
      intercepted = true;
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const { startServer } = await import(url);
    requireEvidence(intercepted, 'Could not replace the production listener for the zero-client trial');
    return startServer;
  } finally { hooks.deregister(); }
}

let headlessServer;
export async function startClockServerWithoutListener({ dbPath, zones }) {
  const startServer = await (headlessServer ??= loadClockServerWithoutListener());
  return startServer({ host: '127.0.0.1', port: 0, accounts: { unused: randomBytes(32).toString('hex') }, dbPath, playtest: true, zones });
}

export function verifyRetiredClockEpoch(dir, level, retired, current, clock) {
  const file = join(dir, 'clock-target.txt'), before = read(file);
  const parsed = parseClockTarget(before);
  requireEvidence(parsed && retired !== current && parsed.epoch === current &&
    parsed.minute === clock.minute && parsed.weather === clock.weather, 'No new epoch target to test');
  const stale = connectSimulation(dir, level, { clockEpoch: retired });
  try { stale.syncClock(clock); } finally { stale.close(); }
  requireEvidence(read(file) === before, 'A retired epoch could overwrite the cold worker target');
}

function worldIdentity(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const entries = db.prepare("SELECT key, value FROM world_meta WHERE key IN ('world_id', 'epoch')").all();
    const data = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
    const characters = db.prepare('SELECT count(*) AS count FROM characters').get().count;
    const epoch = Number(data.epoch);
    requireEvidence(/^[a-f0-9]{32}$/.test(data.world_id) && Number.isSafeInteger(epoch) && epoch > 0,
      'Invalid persisted clock identity');
    return { worldId: data.world_id, epoch, characters };
  } finally { db.close(); }
}

function allocate(sourcePath, rootPath) {
  const source = realpathSync(sourcePath), requested = resolve(rootPath), parent = dirname(requested);
  const root = join(realpathSync(parent), relative(parent, requested));
  const separation = relative(source, root);
  requireEvidence(separation && (isAbsolute(separation) || separation === '..' || separation.startsWith('..' + sep)),
    'Use a fresh output directory outside the closed source Game');
  requireEvidence(entry(source)?.isDirectory() && !entry(join(source, '.zonem-host.lock')) &&
    !entry(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')), 'Use a closed disposable source Game');
  mkdirSync(root, { mode: 0o700 });
  return { source, root };
}

function verifiedShutdown(root, level, dir) {
  const saves = join(root, 'appdata', 'zonem_saves');
  const manifest = JSON.parse(read(join(saves, `zonem-${level}.json`), 8192) ?? 'null');
  requireEvidence(manifest?.level === level && new RegExp(`^zonem_${level}_[0-9a-f]{32}$`).test(manifest.stem) &&
    manifest.companion && read(join(dir, 'worker-saved.txt'), 96) === `${manifest.stem} marshal\n` &&
    read(join(dir, 'quit.txt'), 96) === `save ${manifest.stem}\n`, 'Worker stop did not commit a native and Marshal checkpoint');
  for (const [extension, record] of [['.scop', manifest], ['.scoc', manifest.companion]]) {
    const file = entry(join(saves, manifest.stem + extension));
    requireEvidence(file?.isFile() && file.size > 0 && file.size === record.size && /^[a-f0-9]{64}$/.test(record.sha256),
      'Worker checkpoint file is missing or incomplete');
  }
  return manifest;
}

export function classifyStaleRelease({ receipt, before, after, target, finalTarget, lastSerial }) {
  const parsed = parseClockTarget(target);
  const held = !!parsed && parsed.epoch === before?.epoch && parsed.serial === receipt?.serial &&
    target === finalTarget && receipt.serial === lastSerial;
  const elapsedNativeMs = before && after && before.epoch === after.epoch ? after.nativeMs - before.nativeMs : null;
  const slowed = receipt?.action === 'slowing' && Math.abs((before?.factor ?? 0) - 5.4) < 0.02;
  const result = !held || !(elapsedNativeMs > 6000) ? 'incomplete' : !slowed ? 'unexercised' :
    Math.abs(after.factor - 6) < 0.02 ? 'released' : 'not-released';
  return { result, held, elapsedNativeMs };
}

const defaults = { lateSeconds: 45, settleSeconds: 120, steadySeconds: 120, afterSeconds: 120,
  staleSeconds: 10, slowWaitSeconds: 25, resumeSeconds: 15, maxDrift: 2 };

export async function runClockDriftLive({ source: sourcePath, root: rootPath, observeDate = false, requireStaleRelease = false, ...options }, {
  start = startWorker, openServer = startClockServerWithoutListener, signal = new AbortController().signal,
} = {}) {
  if (start === startWorker) requireHiddenWorker();
  const plan = { ...defaults, ...options };
  for (const [key, value] of Object.entries(plan)) {
    const minimum = { lateSeconds: 10, settleSeconds: 0, steadySeconds: 10, afterSeconds: 10,
      staleSeconds: 8, slowWaitSeconds: 0, resumeSeconds: 10, maxDrift: 0 }[key];
    requireEvidence(Number.isSafeInteger(value) && value >= minimum && value <= (key === 'maxDrift' ? 30 : 14400), `Invalid ${key}`);
  }
  signal.throwIfAborted();
  const { source, root } = allocate(sourcePath, rootPath);
  const dbPath = join(root, 'world.sqlite'), begun = performance.now();
  const now = () => Math.round(performance.now() - begun);
  const measurements = createDriftMeasurements();
  const report = { outcome: 'failed', clientCount: 0, plan, observeDate, phases: measurements.phases, recent: measurements.recent,
    world: { ticks: 0, advancedMinutes: 0 }, workers: {}, cadenceTargetMs: period };
  const slots = new Map(levels.map((level) => [level, { level, root: join(root, level), paused: false }]));
  let server, poll, failure, currentTick, lastWorld;

  async function boot(slot, fresh) {
    signal.throwIfAborted();
    const worker = await start(slot.root, { level: slot.level, persist: true, workerClock: 'align' });
    const live = slot.live = { worker, targets: new Map(), lastSerial: 0 };
    const epoch = worker.clockEpoch;
    const dir = join(slot.root, 'appdata', 'zonem');
    requireEvidence(worker.dir === dir && epochPattern.test(epoch) && read(join(dir, 'worker-epoch.txt'), 30) === `${epoch}\n` &&
      read(join(dir, 'clock-mode.txt'), 64) === `align ${epoch}${fresh ? ' fresh' : ''}\n`, 'Unexpected worker clock boot policy');
    live.epoch = epoch;
    live.sim = connectSimulation(dir, slot.level, { clockEpoch: epoch });
    const trials = report.workers[slot.level] ??= [];
    requireEvidence(!Object.values(report.workers).flat().some((item) => item.epoch === epoch), 'A worker reused a clock epoch');
    trials.push({ epoch, fresh, startedMs: now() });
    return live;
  }

  async function stop(slot) {
    const live = slot.live;
    if (!live) return;
    live.sim?.close();
    await live.worker.stop();
    requireEvidence(live.worker.child.exitCode === 0 && live.worker.child.signalCode === null && !entry(join(slot.root, '.zonem-host.lock')),
      'Clock worker did not stop cleanly');
    slot.live = undefined;
  }

  const zones = createZones({ enabled: levels, maxResident: 2, async start(level) {
    const slot = slots.get(level);
    await boot(slot, true);
    return { stop: () => stop(slot), simulation: {
      ready: () => slot.live?.sim?.ready() ?? false,
      syncClock(clock) {
        const live = slot.live;
        if (!live?.sim || slot.paused || !alive(live.worker)) return;
        live.sim.syncClock(clock);
        const target = parseClockTarget(read(join(live.worker.dir, 'clock-target.txt')));
        if (target?.epoch !== live.epoch || target.serial <= (live.lastSent ?? 0)) return;
        requireEvidence(target.minute === clock.minute && target.weather === clock.weather, 'Zone received a different persisted world target');
        live.lastSent = target.serial;
        if (live.targets.size === pendingLimit) live.targets.delete(live.targets.keys().next().value);
        const framed = { ...target, level, tick: currentTick.number, phase: currentTick.phase };
        live.targets.set(target.serial, framed);
        measurements.sent(framed);
      },
    } };
  } });

  function collect() {
    const atMs = now();
    for (const slot of slots.values()) {
      const live = slot.live;
      if (!live?.sim || !alive(live.worker)) continue;
      const probe = parseClockObservation(read(join(live.worker.dir, 'clock-drift-observation.txt'), 256), live.epoch, slot.level);
      if (probe && probe.sequence > (live.observation?.sequence ?? 0)) live.observation = { ...probe, atMs };
      const raw = read(join(live.worker.dir, 'clock-sample.txt'), 256);
      const [, serial] = raw?.split(' ', 2) ?? [];
      const target = live.targets.get(+serial);
      const receipt = target && target.serial > live.lastSerial && clockSample(raw, target.epoch, target.serial);
      if (receipt) {
        requireEvidence(receipt.minute === target.minute, 'Clock receipt acknowledged a different target');
        live.lastSerial = target.serial;
        live.receipt = { ...receipt, atMs };
        const observed = live.observation && atMs - live.observation.atMs <= 2500 ? live.observation : undefined;
        measurements.accept(target, receipt, observed, atMs);
      }
    }
  }

  function check() {
    signal.throwIfAborted();
    if (failure) throw failure;
  }
  async function wait(predicate, seconds, message) {
    const deadline = performance.now() + seconds * 1000;
    do {
      check();
      if (predicate()) return true;
      if (!seconds) break;
      await delay(250, undefined, { signal });
    } while (performance.now() < deadline);
    check();
    if (message) throw Error(message);
    return false;
  }
  async function hold(phase, seconds) {
    measurements.setPhase(phase, now());
    await wait(() => false, seconds);
    for (const slot of slots.values()) if (slot.live) requireEvidence(alive(slot.live.worker), `${slot.level} exited during ${phase}`);
  }
  const awaitSamples = (slot) => wait(() => {
    requireEvidence(alive(slot.live.worker), `${slot.level} exited before its clock was observed`);
    return !!slot.live.receipt && !!slot.live.observation;
  }, 110, `No native clock and factor evidence from ${slot.level}`);

  try {
    for (const slot of slots.values()) {
      provisionWorker(source, slot.root);
      const scripts = join(slot.root, 'gamedata', 'scripts');
      const dir = join(slot.root, 'appdata', 'zonem');
      mkdirSync(scripts, { recursive: true });
      mkdirSync(dir, { recursive: true });
      copyFileSync(observer, join(scripts, 'zonem_clock_drift_live.script'), constants.COPYFILE_EXCL);
      if (observeDate) writeFileSync(join(dir, 'clock-drift-date.txt'), 'yes\n', { flag: 'wx' });
    }
    measurements.setPhase('start', now());
    server = await openServer({ dbPath, zones: { ...zones, simulation: { ...zones.simulation, syncClock(clock) {
      try {
        requireEvidence(server.stats().online === 0, 'The zero-client trial received a ZoneM session');
        report.world.ticks++;
        if (lastWorld) {
          const advance = minuteDrift(clock.minute, lastWorld.minute);
          requireEvidence(advance >= 0, 'Persisted world target moved backwards');
          report.world.advancedMinutes += advance;
        }
        lastWorld = clock;
        currentTick = { number: report.world.ticks, phase: measurements.tick(now(), clock.minute) };
        zones.simulation.syncClock(clock);
      } catch (error) { failure ??= error; }
    } } } });
    report.world.initial = worldIdentity(dbPath);
    poll = setInterval(() => { try { collect(); } catch (error) { failure ??= error; } }, 250);

    const west = slots.get(cordon), east = slots.get(garbage);
    await zones.ensure(cordon);
    await awaitSamples(west);
    const beforeLate = lastWorld.minute;
    await hold('cordonAlone', plan.lateSeconds);
    report.lateStart = { cordonTargetBefore: beforeLate, garbageTargetAtStart: lastWorld.minute, atMs: now() };
    measurements.setPhase('garbageStartup', now());
    await zones.ensure(garbage);
    await awaitSamples(east);
    await hold('joinWarmup', plan.settleSeconds);
    await hold('joined', plan.steadySeconds);

    measurements.setPhase('checkpointTransition', now());
    const former = east.live;
    const beforeCheckpoint = { cordonSerial: west.live.lastSerial, garbageEpoch: former.epoch, receipt: former.receipt, atMs: now() };
    east.paused = true;
    await stop(east);
    const checkpoint = verifiedShutdown(east.root, garbage, former.worker.dir);
    const resumed = await boot(east, false);
    east.paused = false;
    await awaitSamples(east);
    verifyRetiredClockEpoch(resumed.worker.dir, garbage, former.epoch, resumed.epoch, lastWorld);
    requireEvidence(west.live.lastSerial > beforeCheckpoint.cordonSerial, 'Cordon did not advance while Garbage stopped and cold-loaded');
    report.checkpoint = { ...beforeCheckpoint, stem: checkpoint.stem, native: checkpoint.sha256, marshal: checkpoint.companion.sha256,
      coldEpoch: resumed.epoch, coldReceipt: resumed.receipt, cordonSerialAfter: west.live.lastSerial, retiredEpochFenced: true };
    await hold('restartWarmup', plan.settleSeconds);
    await hold('afterCold', plan.afterSeconds);

    measurements.setPhase('naturalSlowdown', now());
    await wait(() => [...slots.values()].some(({ live }) => live.receipt?.action === 'slowing' &&
      Math.abs((live.observation?.factor ?? 0) - 5.4) < 0.02), plan.slowWaitSeconds);
    for (const slot of slots.values()) slot.paused = true;
    await wait(() => [...slots.values()].every(({ live }) => live.receipt && live.receipt.serial === live.lastSent &&
      live.observation?.atMs >= live.receipt.atMs), 3);
    const staleStart = [...slots.values()].map((slot) => {
      return { slot, receipt: slot.live.receipt, observation: slot.live.observation, target: read(join(slot.live.worker.dir, 'clock-target.txt')) };
    });
    await hold('staleFeed', plan.staleSeconds);
    report.staleRelease = staleStart.map(({ slot, receipt, observation, target }) => {
      const later = slot.live.observation;
      const result = classifyStaleRelease({ receipt, before: observation, after: later, target,
        finalTarget: read(join(slot.live.worker.dir, 'clock-target.txt')), lastSerial: slot.live.lastSerial });
      return { level: slot.level, ...result, before: observation, after: later, lastReceipt: receipt };
    });
    for (const { slot } of staleStart) slot.paused = false;
    await hold('afterStale', plan.resumeSeconds);
    requireEvidence(staleStart.every(({ slot, receipt }) => slot.live.lastSerial > receipt.serial), 'Clock targets did not resume after the stale interval');
    requireEvidence(lastWorld && report.world.advancedMinutes > 0 && minuteDrift(report.lateStart.garbageTargetAtStart, beforeLate) > 0,
      'No advancing persisted world evidence before the second worker');
    report.world.final = worldIdentity(dbPath);
    requireEvidence(JSON.stringify(report.world.initial) === JSON.stringify(report.world.final) && report.world.final.characters === 0,
      'World identity, epoch or zero-player persistence changed during the trial');

    const violations = report.violations = [];
    for (const [name, seconds] of [['joined', plan.steadySeconds], ['afterCold', plan.afterSeconds]]) {
      const observed = measurements.phases[name];
      const minimumPairs = Math.max(3, Math.floor(seconds * 1000 / period * 0.7));
      if (observed.pair.count < minimumPairs) violations.push(`${name} had too few paired production targets`);
      if (observed.pair.maxAbs > 2 * plan.maxDrift) violations.push(`${name} exceeded the pair drift bound`);
      for (const level of levels) if (observed.levels[level].after.maxAbs > plan.maxDrift)
        violations.push(`${name} ${level} exceeded the world drift bound`);
    }
    if (report.staleRelease.some(({ result }) => ['incomplete', 'not-released'].includes(result)) ||
        (requireStaleRelease && !report.staleRelease.some(({ result }) => result === 'released')))
      violations.push('Stale factor release was not verified');
    report.outcome = violations.length ? 'drift-or-incomplete' : 'measured';
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    clearInterval(poll);
    measurements.finish(now());
    const errors = [];
    try { await server?.close(); } catch (error) { errors.push(error.message); }
    try { await zones.stop(); } catch (error) { errors.push(error.message); }
    // A starter that fails after obtaining the child is not retained by createZones.
    const survivors = await Promise.allSettled([...slots.values()].filter(({ live }) => live && alive(live.worker)).map(stop));
    errors.push(...survivors.flatMap((event) => event.status === 'rejected' ? [event.reason.message] : []));
    if (errors.length) { report.shutdownErrors = errors; report.outcome = 'failed'; }
    writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    if (errors.length && !report.error) throw Error(`Clock trial cleanup failed: ${errors.join(', ')}`);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, hidden: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' },
    'observe-date': { type: 'boolean' }, 'require-stale-release': { type: 'boolean' },
    'late-seconds': { type: 'string' }, 'settle-seconds': { type: 'string' }, 'steady-seconds': { type: 'string' },
    'after-seconds': { type: 'string' }, 'stale-seconds': { type: 'string' }, 'slow-wait-seconds': { type: 'string' },
    'resume-seconds': { type: 'string' }, 'max-drift': { type: 'string' },
  } });
  requireEvidence(values.live && values.hidden && values.source && values.root,
    'Use --live --hidden --source CLOSED_GAME --root NEW_DIRECTORY');
  const { live, hidden, source, root, ...flags } = values;
  const options = Object.fromEntries(Object.entries(flags).map(([key, value]) => [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
    typeof value === 'string' ? Number(value) : value]));
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const report = await runClockDriftLive({ source, root, ...options }, { signal: cancel.signal });
    console.log(`${report.outcome}. Report: ${join(root, 'report.json')}`);
    if (report.outcome !== 'measured') process.exitCode = 1;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
