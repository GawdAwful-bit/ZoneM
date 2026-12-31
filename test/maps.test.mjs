import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const levels = ['l01_escape', 'l02_garbage', 'k01_darkscape', 'l03_agroprom'];
const pairs = [
  ['esc_space_restrictor_to_garbage_1', 0, 1], ['esc_space_restrictor_to_garbage_2', 0, 1],
  ['gar_space_restrictor_to_escape_1', 1, 0], ['gar_space_restrictor_to_escape_2', 1, 0],
  ['esc_space_restrictor_to_darkscape_1', 0, 2], ['ds_space_restrictor_to_escape', 2, 0],
  ['gar_space_restrictor_to_agroprom_1', 1, 3], ['gar_space_restrictor_to_agroprom_2', 1, 3],
  ['agr_space_restrictor_to_garbage_1', 3, 1], ['agr_space_restrictor_to_garbage_2', 3, 1],
];
const routes = pairs.map(([id, a, b], index) => {
  const from = levels[a], to = levels[b], x = index * 60;
  return {
    id, from, to,
    trigger: { level: from, x, y: 0, z: 0 },
    handoff: { level: from, x: x + 1, y: 0, z: 0 },
    arrival: { level: to, x: x + 30, y: 0, z: 0, levelVertexId: index, gameVertexId: b },
  };
});

async function fixtures(t, { missing, failLevel } = {}) {
  const parent = realpathSync(tmpdir());
  const temp = mkdtempSync(join(parent, 'zonem maps test '));
  const game = join(temp, 'Game');
  mkdirSync(game);
  const work = join(temp, 'workers');
  const portalDir = join(temp, 'portals');
  const launched = [];
  const provisioned = [];
  const stopped = [];
  const timers = new Set();
  const geometryLevels = [];
  const checkedRoutes = [];
  const key = `zonem-maps-test-${randomUUID()}`;
  t.after(() => {
    for (const timer of timers) clearInterval(timer);
    delete globalThis[Symbol.for(key)];
    if (dirname(temp) === parent) rmSync(temp, { recursive: true, force: true, maxRetries: 2 });
  });

  globalThis[Symbol.for(key)] = {
    loadPortals({ spawnPath, sectionsPath, levels: enabled }) {
      assert.equal(spawnPath, join(portalDir, 'spawns', 'all.spawn'));
      assert.equal(sectionsPath, join(portalDir, 'configs', 'sr_teleport_sections.ltx'));
      const available = routes.filter((r) => r.id !== missing && enabled.includes(r.from) && enabled.includes(r.to));
      return {
        routes: available, levels: enabled,
        destination(pose, wanted) {
          return available.find((r) => r.from === pose.level && r.to === wanted && r.trigger.x === pose.x)?.arrival;
        },
        enteringChanger(pose, next) {
          const route = available.find((r) => r.from === pose.level && r.trigger.x === pose.x && r.handoff.x === next.x);
          if (route) checkedRoutes.push(route.id);
          return !!route;
        },
      };
    },
    loadGeometry(folder, level) {
      assert.equal(folder, join(temp, level));
      geometryLevels.push(level);
      return { allows: (from, to) => from.level === level && to.level === level,
        nearestNode: ({ levelVertexId }) => ({ id: levelVertexId }) };
    },
    provisionWorker(source, folder) {
      assert.equal(source, game);
      provisioned.push(folder);
      mkdirSync(folder);
      return folder;
    },
    async startWorker(folder, { level, persist }) {
      assert.equal(folder, join(work, level));
      assert.equal(persist, false);
      if (level === failLevel) throw Error(`Simulated startup failure in ${level}`);
      launched.push(level);
      const dir = join(folder, 'appdata', 'zonem');
      const lock = join(folder, '.zonem-host.lock');
      mkdirSync(dir, { recursive: true });
      writeFileSync(lock, 'mock worker\n', { flag: 'wx' });
      const child = { pid: 5000 + launched.length, exitCode: null, signalCode: null };
      let sequence = 0;
      const publish = () => writeFileSync(join(dir, 'population-out.txt'),
        `${++sequence}\nn body-${level} 0 0 0 0 1 s stalker actors/stalker.ogf -\nEND\n`);
      publish();
      const timer = setInterval(publish, 25);
      timers.add(timer);
      return {
        dir, child,
        async stop() {
          clearInterval(timer);
          timers.delete(timer);
          unlinkSync(lock);
          child.exitCode = 0;
          stopped.push(level);
        },
      };
    },
  };

  const entry = new URL(`../harness/maps.mjs?fixture=${key}`, import.meta.url).href;
  const doubles = new Map([
    ['../src/portals.mjs', ['loadPortals']], ['../src/geometry.mjs', ['loadGeometry']],
    ['../dedicated/worker.mjs', ['provisionWorker', 'startWorker']],
  ]);
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL !== entry || !doubles.has(specifier)) return nextResolve(specifier, context);
      const methods = doubles.get(specifier).map((name) =>
        `export const ${name} = (...args) => globalThis[Symbol.for(${JSON.stringify(key)})].${name}(...args);`);
      return { url: 'data:text/javascript,' + encodeURIComponent(methods.join('\n')), shortCircuit: true };
    },
  });
  try {
    const { verifyMaps } = await import(entry);
    return { verifyMaps, game, work, portalDir, temp, launched, provisioned, stopped, geometryLevels, checkedRoutes };
  } finally {
    hook.deregister();
  }
}

test('two-map and expanded offline runs check the exact directed route sets and never provision a worker', async (t) => {
  const f = await fixtures(t);
  const options = { portalDir: f.portalDir, offline: true };
  const base = await f.verifyMaps(options);
  assert.ok(base.ok, base.errors.join('\n'));
  assert.deepEqual(base.levels, levels.slice(0, 2));
  assert.deepEqual(base.coverage.directions, { l01_escape: 2, l02_garbage: 2 });
  assert.deepEqual(f.checkedRoutes.splice(0), routes.slice(0, 4).map(({ id }) => id));

  const extended = await f.verifyMaps({ ...options, expanded: true, geometry: join(f.temp, levels[0]),
    garbageGeometry: join(f.temp, levels[1]), darkscapeGeometry: join(f.temp, levels[2]),
    agropromGeometry: join(f.temp, levels[3]) });
  assert.ok(extended.ok, extended.errors.join('\n'));
  assert.deepEqual(extended.levels, levels);
  assert.equal(extended.coverage.expected, 10);
  assert.equal(extended.coverage.found, 10);
  assert.deepEqual(f.checkedRoutes, routes.map(({ id }) => id));
  assert.deepEqual(f.geometryLevels, levels);
  assert.deepEqual(levels.map((level) => extended.collision[level].arrivals.length), [3, 4, 1, 2]);
  assert.deepEqual(f.provisioned, []);
});

test('a missing expanded direction fails before creating workers', async (t) => {
  const missing = 'ds_space_restrictor_to_escape';
  const f = await fixtures(t, { missing });
  const report = await f.verifyMaps({ ...f, expanded: true });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes(missing)));
  assert.deepEqual(f.provisioned, []);
  assert.equal(existsSync(f.work), false);
});

test('expanded host mode keeps four independent mocked worker feeds resident and stops them', async (t) => {
  const f = await fixtures(t);
  // The sampler runs every 100 ms and needs three distinct observations.
  // Allow cold CI workers to deschedule the sampler without weakening the count.
  const report = await f.verifyMaps({ ...f, expanded: true, idleMs: 1500, timeoutMs: 3000 });
  assert.ok(report.ok, report.errors.join('\n'));
  assert.deepEqual(f.launched, levels);
  assert.deepEqual([...f.stopped].sort(), [...levels].sort());
  assert.deepEqual(f.provisioned.map((folder) => basename(folder)), levels);
  assert.equal(report.idle.players, 0);
  assert.equal(new Set(report.workers.map((record) => record.pid)).size, 4);
  assert.equal(new Set(report.workers.map((record) => record.workerDir)).size, 4);
  for (const worker of report.workers) {
    assert.ok(worker.nativeReady && worker.resident && worker.advancingFrames >= 3);
    assert.equal(worker.shutdown.exitCode, 0);
    assert.equal(worker.shutdown.lockReleased, true);
  }
});

test('expanded startup failure cleans up previously launched workers', async (t) => {
  const f = await fixtures(t, { failLevel: levels[3] });
  const report = await f.verifyMaps({ ...f, expanded: true, idleMs: 450, timeoutMs: 3000 });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes('Simulated startup failure')));
  assert.deepEqual(f.launched, levels.slice(0, 3));
  assert.deepEqual([...f.stopped].sort(), [...f.launched].sort());
  assert.ok(report.workers.every(({ shutdown }) => shutdown.lockReleased));
});

test('CLI accepts expanded offline mode and reports failures without creating workers', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'zonem maps cli '));
  t.after(() => rmdirSync(temp));
  const cli = fileURLToPath(new URL('../harness/maps.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--expanded', '--offline', '--portal-dir', temp], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'offline');
  assert.deepEqual(report.levels, levels);
  assert.deepEqual(report.workers, []);
});
