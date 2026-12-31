import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../dedicated/server.mjs';
import { provisionWorker } from '../dedicated/worker.mjs';
import { provisionZones } from '../dedicated/provision-zones.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const meadow = 'y04_pole';
const darkscape = 'k01_darkscape';

function write(directory, name, contents) {
  const file = join(directory, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

async function fixture(t, { holdPort = false, keepCordon = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-provision-zones-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'private server');
  const game = join(root, 'source Game');
  const portalDir = join(root, 'stock portals');
  const geometryDir = join(root, 'geometry');
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  t.after(() => listener.close());
  if (!holdPort) await new Promise((done) => listener.close(done));
  write(game, 'bin/AnomalyDX11.exe', 'disposable test fixture, not an executable');
  write(game, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n');
  write(game, 'db/configs/configs.db0', 'stock test bytes');
  write(game, 'appdata/private.txt', 'source state');
  write(portalDir, 'spawns/all.spawn', 'fixture spawn');
  write(portalDir, 'configs/sr_teleport_sections.ltx', 'fixture sections');
  const oldCordon = join(root, 'already provisioned Cordon');
  if (keepCordon) {
    provisionWorker(game, oldCordon);
    write(oldCordon, 'appdata/zonem_saves/preserved.scop', 'original worker save');
  }
  const original = [
    '# Preserve this comment', 'name=Private fixture', `port=${port}`, 'persistSimulation=false',
    ...(keepCordon ? [`simulationGame=${oldCordon}`] : []), '',
  ].join('\r\n');
  write(directory, 'server.cfg', original);
  write(directory, 'accounts.json', '{"fixture":"private"}');
  function loadPortals({ spawnPath, sectionsPath, levels }) {
    assert.equal(readFileSync(spawnPath, 'utf8'), 'fixture spawn');
    assert.equal(readFileSync(sectionsPath, 'utf8'), 'fixture sections');
    const routes = levels.slice(1).flatMap((to, index) => [
      { from: levels[index], to }, { from: to, to: levels[index] },
    ]);
    return { routes };
  }
  return {
    root, directory, game, portalDir, geometryDir, oldCordon, original, loadPortals, listener,
    options: { directory, game, portalDir, levels: garbage },
  };
}

test('dry run preflights routes, includes the baseline, and creates no workers or config files', async (t) => {
  const { options, directory, original, loadPortals } = await fixture(t);
  const files = readdirSync(directory);
  const result = await provisionZones({ ...options, levels: meadow, dryRun: true }, {
    loadPortals,
    provisionWorker() { assert.fail('dry run attempted to copy a worker'); },
  });
  assert.deepEqual(result.workers.map(({ level }) => level), [cordon, garbage, meadow]);
  assert.equal(result.persistSimulation, true);
  assert.equal(result.maxZoneWorkers, 4);
  assert.deepEqual(readdirSync(directory), files);
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), original);
});

test('adding Garbage preserves an explicit Cordon combat policy, target limit and stock portal data',async t=>{
  const {directory,original,options,loadPortals,oldCordon,portalDir}=await fixture(t,{keepCordon:true});
  write(directory,'server.cfg',original+'npcCombat=true\r\nnpcTargetLimit=12\r\n');
  const result=await provisionZones(options,{loadPortals});
  const config=loadConfig(directory);
  assert.equal(config.npcCombat,true);
  assert.equal(config.npcTargetLimit,12);
  assert.equal(config.simulationGame,oldCordon);
  assert.ok(config.garbageGame && config.garbageGame!==oldCordon);
  assert.equal(config.portalDir,portalDir);
  assert.ok(result);
});

test('provision keeps the existing Cordon and configures stock paths with verified optional geometry', async (t) => {
  const { options, directory, portalDir, geometryDir, oldCordon, original, loadPortals, game } =
    await fixture(t, { keepCordon: true });
  for (const map of [garbage, meadow]) {
    write(geometryDir, `levels/${map}/level.ai`, map + ' ai');
    write(geometryDir, `levels/${map}/level.cform`, map + ' collision');
  }
  const checks = [];
  const services = {
    loadPortals,
    loadGeometry(path, level) {
      assert.equal(readFileSync(join(path, 'level.ai'), 'utf8'), level + ' ai');
      assert.equal(readFileSync(join(path, 'level.cform'), 'utf8'), level + ' collision');
      checks.push(level);
    },
  };
  const result = await provisionZones({ ...options, geometryDir, levels: `${meadow},${darkscape}`, maxZoneWorkers: 3 }, services);
  const config = loadConfig(directory);
  assert.equal(config.simulationGame, oldCordon);
  assert.equal(readFileSync(join(oldCordon, 'appdata/zonem_saves/preserved.scop'), 'utf8'), 'original worker save');
  assert.equal(config.garbageGame, join(directory, 'workers', garbage));
  assert.equal(config.darkscapeGame, join(directory, 'workers', darkscape));
  assert.equal(config.additionalWorkers[meadow], join(directory, 'workers', meadow));
  assert.equal(config.maxZoneWorkers, 3);
  assert.equal(config.persistSimulation, true);
  assert.equal(config.garbageGeometryDir, join(geometryDir, 'levels', garbage));
  assert.equal(config.portalDir, result.portalDir);
  assert.notEqual(config.portalDir, portalDir);
  assert.deepEqual(checks, [garbage, meadow, meadow]);
  assert.equal(readFileSync(join(config.portalDir, 'levels', meadow, 'level.ai'), 'utf8'), meadow + ' ai');
  assert.ok(!existsSync(join(portalDir, 'levels')));
  assert.equal(readFileSync(result.backup, 'utf8'), original);
  assert.match(readFileSync(join(directory, 'server.cfg'), 'utf8'), /^# Preserve this comment\r\n/);
  assert.equal(readFileSync(join(directory, 'accounts.json'), 'utf8'), '{"fixture":"private"}');
  assert.equal(readFileSync(join(game, 'appdata/private.txt'), 'utf8'), 'source state');
  for (const { path, existing } of result.workers.filter(({ existing }) => !existing)) {
    assert.ok(existsSync(join(path, '.zonem-host')));
    assert.ok(!existing && !existsSync(join(path, 'appdata')));
  }
  const rerun = await provisionZones({ ...options, portalDir: config.portalDir, levels: meadow }, {
    ...services, provisionWorker() { assert.fail('rerun attempted to replace a worker'); },
  });
  assert.ok(rerun.workers.every(({ existing }) => existing));
  assert.equal(loadConfig(directory).darkscapeGame, config.darkscapeGame);
  assert.equal(loadConfig(directory).maxZoneWorkers, 3);
});

test('preflight refuses unsupported maps, disconnected routes, and orphaned destinations', async (t) => {
  const { options, directory, original, loadPortals } = await fixture(t);
  await assert.rejects(provisionZones({ ...options, levels: 'l04u_labx18' }, { loadPortals }), /supported engine level IDs/);
  await assert.rejects(provisionZones({ ...options, levels: `${garbage},${garbage}` }, { loadPortals }), /distinct/);
  await assert.rejects(provisionZones({ ...options, levels: meadow, maxZoneWorkers: 2 }, { loadPortals }), /between 3 and/);
  await assert.rejects(provisionZones({ ...options, levels: meadow }, {
    loadPortals: () => ({ routes: [{ from: cordon, to: garbage }, { from: garbage, to: cordon },
      { from: garbage, to: meadow }] }),
  }), /round trip.*y04_pole/);
  const orphan = join(directory, 'workers', garbage);
  write(orphan, 'keep.txt', 'unconfigured existing directory');
  await assert.rejects(provisionZones(options, { loadPortals }), /destination already exists/);
  assert.equal(readFileSync(join(orphan, 'keep.txt'), 'utf8'), 'unconfigured existing directory');
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), original);
});

test('a busy server port or existing worker lock prevents any provisioning', async (t) => {
  const { options, directory, listener, oldCordon, loadPortals, original } =
    await fixture(t, { holdPort: true, keepCordon: true });
  await assert.rejects(provisionZones(options, { loadPortals }), /Stop the dedicated server/);
  await new Promise((done) => listener.close(done));
  write(oldCordon, '.zonem-host.lock', 'existing lock');
  await assert.rejects(provisionZones(options, { loadPortals }), /Stop the worker for l01_escape/);
  assert.equal(readFileSync(join(oldCordon, '.zonem-host.lock'), 'utf8'), 'existing lock');
  assert.ok(!existsSync(join(directory, 'workers')));
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), original);
});

test('worker copy failure removes only newly created directories and leaves the configuration intact', async (t) => {
  const { options, directory, oldCordon, loadPortals, original } = await fixture(t, { keepCordon: true });
  await assert.rejects(provisionZones({ ...options, levels: meadow }, {
    loadPortals,
    provisionWorker(source, destination) {
      if (destination.endsWith(meadow)) throw Error('fixture worker copy failed');
      return provisionWorker(source, destination);
    },
  }), /fixture worker copy failed/);
  assert.deepEqual(readdirSync(directory).sort(), ['accounts.json', 'server.cfg']);
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), original);
  assert.ok(!existsSync(join(oldCordon, '.zonem-host.lock')));
  assert.equal(readFileSync(join(oldCordon, 'appdata/zonem_saves/preserved.scop'), 'utf8'), 'original worker save');
});
