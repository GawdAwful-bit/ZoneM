import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { loadPortals } from '../src/portals.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { createPopulation } from '../src/population.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { createZones } from '../src/zones.mjs';

const CORDON = 'l01_escape';
const GARBAGE = 'l02_garbage';
const DARKSCAPE = 'k01_darkscape';
const AGROPROM = 'l03_agroprom';
const DEFAULT_IDLE_MS = 10000;
const DEFAULT_TIMEOUT_MS = 120000;
const baseLevels = [CORDON, GARBAGE];
const expandedLevels = [...baseLevels, DARKSCAPE, AGROPROM];
const expected = new Map([
  ['esc_space_restrictor_to_garbage_1', [CORDON, GARBAGE]],
  ['esc_space_restrictor_to_garbage_2', [CORDON, GARBAGE]],
  ['gar_space_restrictor_to_escape_1', [GARBAGE, CORDON]],
  ['gar_space_restrictor_to_escape_2', [GARBAGE, CORDON]],
  ['esc_space_restrictor_to_darkscape_1', [CORDON, DARKSCAPE]],
  ['ds_space_restrictor_to_escape', [DARKSCAPE, CORDON]],
  ['gar_space_restrictor_to_agroprom_1', [GARBAGE, AGROPROM]],
  ['gar_space_restrictor_to_agroprom_2', [GARBAGE, AGROPROM]],
  ['agr_space_restrictor_to_garbage_1', [AGROPROM, GARBAGE]],
  ['agr_space_restrictor_to_garbage_2', [AGROPROM, GARBAGE]],
]);
const directions = [['east', 0.25, 0], ['west', -0.25, 0], ['north', 0, 0.25], ['south', 0, -0.25]];
const usage = `Usage: node harness/maps.mjs --portal-dir DIR (--game GAME --work NEW_DIR | --offline)
  [--expanded] [--geometry CORDON_DIR] [--garbage-geometry GARBAGE_DIR]
  [--darkscape-geometry DARKSCAPE_DIR] [--agroprom-geometry AGROPROM_DIR] [--idle-ms N] [--timeout-ms N]`;

function integer(value, fallback, min, max, name) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw Error(`--${name} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

function cli(args) {
  const { values } = parseArgs({ args, options: {
    game: { type: 'string' }, work: { type: 'string' }, 'portal-dir': { type: 'string' },
    geometry: { type: 'string' }, 'garbage-geometry': { type: 'string' },
    'darkscape-geometry': { type: 'string' }, 'agroprom-geometry': { type: 'string' },
    'idle-ms': { type: 'string' }, 'timeout-ms': { type: 'string' }, offline: { type: 'boolean' },
    expanded: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return { help: true };
  if (!values['portal-dir'] || (values.offline ? values.game || values.work : !values.game || !values.work)) {
    throw Error(usage);
  }
  return {
    game: values.game, work: values.work, portalDir: values['portal-dir'], offline: !!values.offline,
    expanded: !!values.expanded,
    geometry: values.geometry, garbageGeometry: values['garbage-geometry'],
    darkscapeGeometry: values['darkscape-geometry'], agropromGeometry: values['agroprom-geometry'],
    idleMs: integer(values['idle-ms'], DEFAULT_IDLE_MS, 5000, 600000, 'idle-ms'),
    timeoutMs: integer(values['timeout-ms'], DEFAULT_TIMEOUT_MS, 1000, 600000, 'timeout-ms'),
  };
}

function requireCheck(ok, message) {
  if (!ok) throw Error(message);
}

function inspectCatalogue(folder, levels) {
  const catalogue = loadPortals({
    spawnPath: join(folder, 'spawns', 'all.spawn'),
    sectionsPath: join(folder, 'configs', 'sr_teleport_sections.ltx'),
    levels,
  });
  const routes = [...expected].filter(([, [from, to]]) => levels.includes(from) && levels.includes(to));
  for (const [id, [from, to]] of routes) {
    const matches = catalogue.routes.filter((route) => route.id === id && route.from === from && route.to === to);
    requireCheck(matches.length === 1, `Expected exactly one stock route for ${id}`);
    const route = matches[0];
    const arrival = catalogue.destination(route.trigger, to);
    requireCheck(arrival && ['level', 'x', 'y', 'z', 'levelVertexId', 'gameVertexId']
      .every((key) => arrival[key] === route.arrival[key]), `Wrong stock arrival for ${id}`);
    requireCheck(catalogue.enteringChanger(route.trigger, route.handoff), `Stock handoff rejected for ${id}`);
    requireCheck(!catalogue.destination({ ...route.trigger, x: route.trigger.x + 10000 }, to),
      `Remote position accepted for ${id}`);
  }
  requireCheck(catalogue.routes.length === routes.length, `Expected ${routes.length} directed stock routes, found ${catalogue.routes.length}`);
  const directions = Object.fromEntries(levels.map((level) => [level, catalogue.routes.filter((r) => r.from === level).length]));
  return { catalogue, coverage: { expected: routes.length, found: catalogue.routes.length, directions } };
}

function inspectGeometry(options, catalogue) {
  const output = {};
  const paths = {
    [CORDON]: options.geometry, [GARBAGE]: options.garbageGeometry,
    [DARKSCAPE]: options.darkscapeGeometry, [AGROPROM]: options.agropromGeometry,
  };
  for (const level of catalogue.levels) {
    const configured = paths[level];
    const folder = configured ?? join(options.portalDir, 'levels', level);
    if (!configured && !['level.ai', 'level.cform'].some((file) => existsSync(join(folder, file)))) {
      output[level] = { status: 'skipped', reason: 'geometry files were not supplied' };
      continue;
    }
    const geometry = loadGeometry(folder, level);
    const arrivals = [];
    for (const { id, arrival, from } of catalogue.routes.filter((route) => route.to === level)) {
      requireCheck(geometry.allows(arrival, arrival), `Stock arrival outside ${level} geometry for ${id}`);
      const steps = directions.map(([name, x, z]) => ({ name, pose: { ...arrival, x: arrival.x + x, z: arrival.z + z } }));
      const accepted = steps.filter(({ pose }) => geometry.allows(arrival, pose));
      requireCheck(accepted.length, `No 0.25 m horizontal step allowed at ${id} arrival`);
      requireCheck(!geometry.allows(arrival, { ...accepted[0].pose, level: from }), `Cross-zone geometry accepted ${id}`);
      const nearest = geometry.nearestNode(arrival);
      arrivals.push({ id, levelVertexId: arrival.levelVertexId, acceptedSteps: accepted.map(({ name }) => name),
        nearestNodeId: nearest?.id ?? null });
    }
    output[level] = { status: 'passed', arrivals };
  }
  return output;
}

function createRunFolder(game, work) {
  const source = realpathSync(resolve(game));
  const requested = resolve(work);
  // Require an existing parent so we can check the actual path before creating anything.
  const parent = realpathSync(dirname(requested));
  const root = join(parent, basename(requested));
  const fromSource = relative(source, root);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep))) {
    throw Error('Choose a new --work directory outside the source Game directory');
  }
  mkdirSync(root);
  return { source, root };
}

function readMailbox(folder, name) {
  try { return readFileSync(join(folder, name), 'utf8'); }
  catch (error) {
    if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) return '';
    throw error;
  }
}

function sample(worker) {
  if (worker.child.exitCode !== null || worker.child.signalCode !== null) {
    throw Error(`${worker.level} worker exited unexpectedly`);
  }
  if (readMailbox(worker.dir, 'worker-error.txt').trim()) {
    throw Error(`${worker.level} worker reported an engine script error in its mailbox`);
  }
  const raw = readMailbox(worker.dir, 'population-out.txt');
  if (!raw || !worker.population.ingest(raw, performance.now())) return;
  const [sequence, ...rows] = raw.trimEnd().split('\n');
  const counts = { stalkers: 0, mutants: 0, alive: 0 };
  for (const row of rows.slice(0, -1)) {
    const [, , , , , , hp, kind] = row.split(/[ \t]+/);
    counts[kind === 's' ? 'stalkers' : 'mutants']++;
    if (+hp > 0) counts.alive++;
  }
  worker.frames++;
  worker.sequence = Number(sequence);
  worker.counts = counts;
}

async function ready(worker, timeoutMs, signal) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    sample(worker);
    if (worker.simulation.ready() && worker.counts?.alive > 0) return;
    if (performance.now() >= deadline) throw Error(`Timed out waiting for living native ${worker.level} population`);
    await delay(100, undefined, { signal });
  }
}

async function measureWorkers(options, levels, report, signal) {
  const { source, root } = createRunFolder(options.game, options.work);
  report.runDir = root;
  const workers = new Map();
  const zones = createZones({
    enabled: levels,
    async start(level) {
      signal?.throwIfAborted();
      const started = performance.now();
      const folder = provisionWorker(source, join(root, level));
      const provisionMs = Math.round(performance.now() - started);
      signal?.throwIfAborted();
      const launchTime = performance.now();
      const host = await startWorker(folder, { level, persist: false });
      let simulation;
      try {
        simulation = connectSimulation(host.dir, level);
      } catch (error) {
        await host.stop();
        throw error;
      }
      const record = { level, workerDir: folder, pid: host.child.pid, provisionMs, nativeReady: false };
      report.workers.push(record);
      workers.set(level, { ...host, level, simulation, population: createPopulation(level), frames: 0, launchTime, record });
      return {
        simulation,
        async stop() {
          const started = performance.now();
          simulation.close();
          try {
            await host.stop();
          } finally {
            record.shutdown = { ms: Math.round(performance.now() - started), exitCode: host.child.exitCode,
              signal: host.child.signalCode, lockReleased: !existsSync(join(folder, '.zonem-host.lock')) };
          }
          const { exitCode, signal: exitSignal, lockReleased } = record.shutdown;
          requireCheck(exitCode === 0 && exitSignal === null && lockReleased, `${level} did not shut down cleanly`);
        },
      };
    },
  });

  try {
    for (const level of levels) {
      await zones.ensure(level);
      const worker = workers.get(level);
      await ready(worker, options.timeoutMs, signal);
      Object.assign(worker.record, { nativeReady: true, readyMs: Math.round(performance.now() - worker.launchTime),
        firstPopulation: worker.counts, readySequence: worker.sequence });
    }
    requireCheck(
      new Set(report.workers.map((worker) => worker.workerDir)).size === levels.length &&
      new Set(report.workers.map((worker) => worker.pid)).size === levels.length &&
      report.workers.every((worker) => Number.isInteger(worker.pid) && worker.pid > 0),
      'Expected a separate worker folder and process for each map',
    );
    for (const worker of workers.values()) sample(worker);
    const baseline = new Map([...workers].map(([level, worker]) => [level, worker.frames]));
    const started = performance.now();
    while (true) {
      signal?.throwIfAborted();
      for (const worker of workers.values()) sample(worker);
      requireCheck(zones.simulation.ready(), 'A map population feed went stale during zero-player observation');
      if (performance.now() - started >= options.idleMs) break;
      await delay(100, undefined, { signal });
    }
    report.idle = { players: 0, ms: Math.round(performance.now() - started) };
    for (const [level, worker] of workers) {
      requireCheck(await zones.ensure(level) === worker.simulation, `${level} worker was restarted during observation`);
      const advancingFrames = worker.frames - baseline.get(level);
      requireCheck(advancingFrames >= 3, `${level} did not publish at least three new population frames while idle`);
      Object.assign(worker.record, { resident: true, advancingFrames, idleEndSequence: worker.sequence,
        idleEndPopulation: worker.counts });
    }
  } catch (error) {
    report.errors.push(error.message);
  } finally {
    try { await zones.stop(); }
    catch (error) {
      for (const problem of error instanceof AggregateError ? error.errors : [error]) report.errors.push(problem.message);
    }
  }
}

export async function verifyMaps(options, signal) {
  const levels = options.expanded ? expandedLevels : baseLevels;
  const report = { version: 1, ok: false, mode: options.offline ? 'offline' : 'host', levels: [...levels], coverage: null,
    collision: null, workers: [], idle: null, errors: [] };
  try {
    signal?.throwIfAborted();
    requireCheck(options.expanded || !(options.darkscapeGeometry || options.agropromGeometry),
      '--darkscape-geometry and --agroprom-geometry require --expanded');
    const { catalogue, coverage } = inspectCatalogue(options.portalDir, levels);
    report.coverage = coverage;
    report.collision = inspectGeometry(options, catalogue);
    if (!options.offline) {
      const idleMs = integer(options.idleMs, DEFAULT_IDLE_MS, 1, 600000, 'idle-ms');
      const timeoutMs = integer(options.timeoutMs, DEFAULT_TIMEOUT_MS, 1, 600000, 'timeout-ms');
      await measureWorkers({ ...options, idleMs, timeoutMs }, levels, report, signal);
    }
  } catch (error) {
    report.errors.push(error.message);
  }
  report.ok = report.errors.length === 0;
  return report;
}

if (import.meta.main) {
  try {
    const options = cli(process.argv.slice(2));
    if (options.help) console.log(usage);
    else {
      const cancellation = new AbortController();
      const cancel = () => cancellation.abort(Error('Map verification interrupted'));
      process.once('SIGINT', cancel);
      process.once('SIGTERM', cancel);
      try {
        const report = await verifyMaps(options, cancellation.signal);
        console.log(JSON.stringify(report, null, 2));
        if (!report.ok) process.exitCode = 1;
      } finally {
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
