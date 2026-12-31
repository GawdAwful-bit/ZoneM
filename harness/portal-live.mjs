import { randomBytes } from 'node:crypto';
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { inspectEndpoint } from './geometry-catalogue.mjs';
import { verifyGeometry } from './portal-coverage.mjs';
import { origin, planFromPortalAudit } from './portal-live-plan.mjs';

const mapName = /^[a-z0-9_]{1,64}$/;
const runTag = /^[0-9a-f]{32}$/;
const decimal = /^-?\d+(?:\.\d+)?$/;
const script = new URL('./portal-live.script', import.meta.url);

function uint(value, max) {
  if (!/^(?:0|[1-9]\d*)$/.test(value ?? '')) return;
  const id = Number(value);
  if (Number.isSafeInteger(id) && id <= max) return id;
}

export function parsePortalLiveFrame(text, expected) {
  if (typeof text !== 'string' || text.length > 512 || !text.endsWith('\nEND\n')) return;
  const [header, tag, seq, level, actor, lvid, gvid, sx, sy, sz, extra] = text.slice(0, -5).split(' ');
  const sequence = uint(seq, Number.MAX_SAFE_INTEGER);
  const actorId = uint(actor, 65534), levelVertexId = uint(lvid, 4294967294), gameVertexId = uint(gvid, 65534);
  if (header !== 'portal-live-v1' || !runTag.test(tag ?? '') || tag !== expected || !sequence ||
      !mapName.test(level ?? '') || [actorId, levelVertexId, gameVertexId].includes(undefined) || extra !== undefined ||
      ![sx, sy, sz].every((value) => decimal.test(value ?? '') && Math.abs(Number(value)) <= 100000)) return;
  return { sequence, level, actorId, levelVertexId, gameVertexId, x: Number(sx), y: Number(sy), z: Number(sz) };
}

export function encodePortalLiveLeg(tag, leg) {
  const { step, from, to, arrival, angles } = leg;
  if (!runTag.test(tag) || !Number.isSafeInteger(step) || step < 1 || step > 256 || typeof from !== 'string' ||
      typeof to !== 'string' || !mapName.test(from) || !mapName.test(to) || to === from || arrival?.level !== to ||
      uint(String(arrival.gameVertexId), 65534) === undefined || uint(String(arrival.levelVertexId), 4294967294) === undefined) {
    throw Error('Invalid native portal command');
  }
  const coordinates = [arrival.x, arrival.y, arrival.z, angles?.x, angles?.y, angles?.z];
  if (coordinates.some((value) => !Number.isFinite(value) || Math.abs(value) > 100000)) throw Error('Invalid native portal coordinates');
  return [tag, step, from, to, arrival.gameVertexId, arrival.levelVertexId, ...coordinates.map((n) => n.toFixed(8))].join(' ') + '\n';
}

export function observePortalSettle(previous, next, arrival) {
  const outsideLanding = arrival && (Math.hypot(next.x - arrival.x, next.z - arrival.z) > 4 || Math.abs(next.y - arrival.y) > 2);
  if (outsideLanding) return 0;
  if (!previous || previous.level !== next.level || previous.actorId !== next.actorId ||
      Math.hypot(next.x - previous.x, next.y - previous.y, next.z - previous.z) > 0.15) return 1;
  return previous.settled + 1;
}

function entry(path) { return lstatSync(path, { throwIfNoEntry: false }); }

function read(path, limit = 512) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > limit) return;
    const text = readFileSync(path, 'utf8');
    if (text.length <= limit) return text;
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
}

const mailbox = (dir, name) => join(dir, `portal-live-${name}.txt`);

function dispatch(path, text) {
  const temp = `${path}.new`;
  writeFileSync(temp, text, { flag: 'wx' });
  renameSync(temp, path);
}

async function geometryFor(level, options) {
  for (const batch of options.batches) {
    const map = batch.report.geometry[level];
    if (map?.status === 'passed') return verifyGeometry(join(batch.root, 'levels', level), level, options.plan.levels[level], map);
  }
  throw Error(`No geometry batch attests ${level}`);
}

function populationReader(dir, level) {
  let frames = 0, living = 0;
  const monitor = createPopulation(level, { project(rows) {
    living = rows.filter(({ hp }) => hp > 0).length;
    return rows;
  } });
  return () => {
    if (monitor.ingest(read(join(dir, 'population-out.txt'), 2 * 1024 ** 2), performance.now())) frames++;
    return { frames, living, ready: frames >= 2 && living > 0 && monitor.ready(performance.now()) };
  };
}

async function waitForActor({ host, tag, signal, timeoutMs, level, geometry, leg, previous, population }) {
  const start = performance.now();
  const dir = host.dir;
  let last, geometryCheck, sequence = previous?.sequence ?? 0;
  let populations;
  while (performance.now() - start < timeoutMs) {
    signal.throwIfAborted();
    if (host.child.exitCode !== null || host.child.signalCode !== null) throw Error(`Native worker exited while waiting for ${level}`);
    if (entry(join(dir, 'worker-error.txt')) || read(mailbox(dir, 'error'))?.startsWith(`${tag} `)) {
      throw Error(`Native worker or probe reported an error while waiting for ${level}`);
    }
    populations = population?.();
    const frame = parsePortalLiveFrame(read(mailbox(dir, 'out')), tag);
    if (frame && frame.sequence > sequence) {
      sequence = frame.sequence;
      if (frame.level === level) {
        const settled = observePortalSettle(last, frame, leg?.arrival);
        last = { ...frame, settled };
        geometryCheck = inspectEndpoint(geometry, frame, leg?.from ?? 'portal_live_other');
        if (settled >= 3 && geometryCheck.inBounds && geometryCheck.acceptedSteps.length &&
            geometryCheck.rejectsOtherLevel && (!population || populations.ready)) {
          if (leg && read(mailbox(dir, `sent-${leg.step}`)) !== `${tag} ${leg.step} ${leg.from} ${leg.to}\n`) {
            throw Error(`Missing one-shot request receipt for ${leg.from} to ${leg.to}`);
          }
          return { actor: last, geometry: geometryCheck, population: populations, elapsedMs: Math.round(performance.now() - start) };
        }
      } else if (frame.level !== (leg?.from ?? 'fake_start') || last) {
        throw Error(`Unexpected native level ${frame.level} while waiting for ${level}`);
      }
    }
    await delay(100, undefined, { signal });
  }
  const lastState = last ? `last sequence ${last.sequence}, settle count ${last.settled}, ` +
    `open steps ${geometryCheck.acceptedSteps.length}, population frames ${populations?.frames ?? 'n/a'}` : 'no matching actor frame';
  throw Error(`Timed out waiting for ${level} (${lastState})`);
}

async function withWorker(root, level, report, signal, run) {
  signal.throwIfAborted();
  const tag = randomBytes(16).toString('hex');
  const dir = join(root, 'appdata', 'zonem');
  mkdirSync(dir, { recursive: true });
  // The prior process has exited. A new tag retires every prior-run mailbox.
  dispatch(mailbox(dir, 'arm'), tag + '\n');
  const host = await startWorker(root, { level, persist: false });
  report.pid = host.child.pid;
  let failure;
  try {
    await run(host, tag);
  } catch (error) {
    failure = error;
  } finally {
    try {
      report.bootstrap = parsePortalLiveFrame(read(mailbox(dir, 'bootstrap')), tag) ?? null;
      if (host.child.exitCode === null && host.child.signalCode === null) dispatch(mailbox(dir, 'quit'), tag + '\n');
    } catch (error) {
      report.probeShutdownError = error.message;
    }
    try {
      await host.stop();
      report.stop = { code: host.child.exitCode, signal: host.child.signalCode, lockReleased: !entry(join(root, '.zonem-host.lock')) };
      if (report.stop.code !== 0 || report.stop.signal || !report.stop.lockReleased) throw Error(`Unclean ${level} worker shutdown`);
    } catch (error) {
      if (!failure) failure = error;
      else report.shutdownError = error.message;
    }
  }
  if (failure) throw failure;
}

function provision(source, output) {
  source = realpathSync(source);
  const requested = resolve(output);
  output = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const child = relative(source, output);
  if (!child || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`))) {
    throw Error('Place the new smoke-test folder outside the source game');
  }
  mkdirSync(output);
  const root = provisionWorker(source, join(output, 'worker'));
  const scripts = join(root, 'gamedata', 'scripts');
  mkdirSync(scripts, { recursive: true });
  copyFileSync(fileURLToPath(script), join(scripts, 'zonem_portal_live.script'), constants.COPYFILE_EXCL);
  return { output, root };
}

async function sampleColdStarts({ root, signal, options, report }) {
  for (const level of options.plan.coldStarts) {
    signal.throwIfAborted();
    const record = { level };
    report.coldStarts.push(record);
    try {
      const geometry = await geometryFor(level, options);
      console.error(`Starting private worker on ${level}`);
      await withWorker(root, level, record, signal, async (host, tag) => {
        record.ready = await waitForActor({ host, tag, signal, level, geometry, timeoutMs: options.timeoutMs,
          population: populationReader(host.dir, level) });
      });
      record.status = 'passed';
    } catch (error) {
      record.status = 'failed';
      record.error = error.message;
      if (entry(join(root, '.zonem-host.lock'))) throw error;
    }
  }
}

async function sampleTravel({ root, signal, options, report }) {
  const trip = report.travel = { legs: [] };
  const initial = await geometryFor(origin, options);
  await withWorker(root, origin, trip, signal, async (host, tag) => {
    let ready = trip.start = await waitForActor({ host, tag, signal, level: origin, geometry: initial,
      timeoutMs: options.timeoutMs, population: populationReader(host.dir, origin) });
    for (const leg of options.plan.legs) {
      signal.throwIfAborted();
      const record = { ...leg };
      trip.legs.push(record);
      const geometry = await geometryFor(leg.to, options);
      console.error(`Native leg ${leg.step} ${leg.from} to ${leg.to}`);
      dispatch(mailbox(host.dir, 'travel'), encodePortalLiveLeg(tag, leg));
      ready = record.arrivalEvidence = await waitForActor({ host, tag, signal, level: leg.to, geometry, leg,
        previous: ready.actor, timeoutMs: options.timeoutMs });
    }
  });
}

async function runLive(options) {
  const { root, output } = provision(options.source, options.work);
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Portal smoke interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const report = { version: 1, ok: false, plan: options.plan, coldStarts: [], travel: null };
  try {
    const state = { root, signal: controller.signal, options, report };
    if (!options.travelOnly) await sampleColdStarts(state);
    if (!options.startupOnly) await sampleTravel(state);
    controller.signal.throwIfAborted();
    report.ok = report.coldStarts.every(({ status }) => status === 'passed');
  } catch (error) {
    report.error = error.message;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(join(output, 'report.json'));
  if (!report.ok) process.exitCode = 1;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      live: { type: 'boolean' }, source: { type: 'string' }, work: { type: 'string' },
      'travel-only': { type: 'boolean' }, 'startup-only': { type: 'boolean' },
      'timeout-ms': { type: 'string', default: '90000' },
      audit: { type: 'string', default: join(local, 'portal-batch', 'combined-coverage.json') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
      'surface-root': { type: 'string', default: join(local, 'geometry13', 'stock-surface') },
      'remaining-root': { type: 'string', default: join(local, 'portal-batch') },
    } });
    const plan = planFromPortalAudit(load(values.audit), values['portal-dir'], positionals);
    if (!values.live) console.log(JSON.stringify(plan, null, 2));
    else {
      const timeoutMs = uint(values['timeout-ms'], 180000);
      if (!values.source || !values.work || !timeoutMs || timeoutMs < 5000 || (values['startup-only'] && values['travel-only'])) {
        throw Error('Live mode needs --source GAME and --work NEW_DIR, with at most one mode and a 5000–180000 ms timeout');
      }
      const batches = [values['surface-root'], values['remaining-root']].map((root) => ({ root, report: load(join(root, 'report.json')) }));
      await runLive({ source: values.source, work: values.work, timeoutMs, plan, batches,
        travelOnly: values['travel-only'], startupOnly: values['startup-only'] });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
