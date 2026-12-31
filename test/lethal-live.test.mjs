import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { allocateLethalRoot, findLethalProxies, monitorLethalMailbox, parseLethalSample,
  planLethalLanes, runLethalLive, runLethalScenario } from '../harness/lethal-live.mjs';
import { connectSimulation } from '../src/simulation.mjs';

const target = { id: 'e71_0001', section: 'sim_default_stalker_0', kind: 's', target: '-', x: 0, y: 0, z: 0, yaw: 0, hp: 1 };
const geometry = { nearestNode: (point) => point, clearShot: () => true, allows: () => true };
const plan = planLethalLanes([target], new Map([[target.id, target]]), geometry);

function fixtureDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-lethal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

test('live startup needs explicit opt-in and a fresh root outside a stopped worker', async (t) => {
  await assert.rejects(runLethalLive({}), /Use --live/);
  const dir = fixtureDir(t);
  const source = join(dir, 'source');
  const marker = join(source, '.zonem-host');
  mkdirSync(source);
  assert.throws(() => allocateLethalRoot(source, join(dir, 'run')), /stopped disposable/);
  writeFileSync(marker, 'ZoneM host worker\n');
  assert.throws(() => allocateLethalRoot(source, join(source, 'inside')), /outside/);
  const { root } = allocateLethalRoot(source, join(dir, 'run'));
  assert.ok(existsSync(root));
  assert.throws(() => allocateLethalRoot(source, root), { code: 'EEXIST' });
  writeFileSync(`${marker}.lock`, 'fixture');
  assert.throws(() => allocateLethalRoot(source, join(dir, 'other')), /stopped disposable/);
});

test('lane selection rejects moving, protected, blocked and incorrect stock targets', () => {
  assert.deepEqual(plan.lanes.map((row) => row.id), ['alpha', 'bravo']);
  const choose = (row, graph = geometry, filter) => planLethalLanes([row], new Map([[target.id, target]]), graph, filter);
  assert.equal(choose({ ...target, x: 1 }), undefined);
  assert.equal(choose({ ...target, nativeStoryId: 12 }), undefined);
  assert.equal(choose(target, { ...geometry, clearShot: () => false }), undefined);
  assert.equal(choose(target, geometry, 'dog_normal'), undefined);
});

test('the Lua observer records stock callbacks, terminal HP and native item ownership', async (t) => {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.global.set('source', readFileSync(new URL('../harness/lethal-live.script', import.meta.url), 'utf8'));
  const sample = await lua.doString(String.raw`
    local now, dead, detached = 90, false, false
    local files = {['zonem/lethal-watch.txt'] = '71 sim_default_stalker_0\n'}
    local callbacks = {}
    local npc = {health=1, id=function() return 71 end, section=function() return 'sim_default_stalker_0' end,
      name=function() return 'stable-name' end, alive=function() return not dead end, death_time=function() return dead and 171 or 0 end}
    local item = {id=function() return 77 end, section=function() return 'bandage' end,
      parent=function() if not detached then return npc end end}
    local who = {id=function() return 91 end}
    npc.iterate_inventory = function(self, callback) callback(self,item) end
    db = {actor = {id=function() return 0 end}}
    level = {name=function() return 'l01_escape' end, object_by_id=function(id) assert(id==71); return npc end}
    function time_global() return now end
    function RegisterScriptCallback(event,callback) callbacks[event]=callback end
    function getFS() return {update_path=function(_,_,file) return file end} end
    io.open = function(file, mode)
      if mode=='rb' then return {read=function() return files[file] end, close=function() end} end
      return {write=function(_,data) files[file]=data end, close=function() end}
    end
    assert(loadstring(source))()
    on_game_start()
    callbacks.actor_on_update()
    callbacks.npc_on_hit_callback(npc,0.25,nil,who)
    dead,npc.health,now=true,0,180
    callbacks.npc_on_death_callback(npc,who)
    callbacks.npc_on_hit_callback(npc,1,nil,who)
    callbacks.actor_on_update()
    assert(files['zonem/lethal-sample.txt']:find('i 77 bandage',1,true))
    detached,now=true,270
    callbacks.actor_on_update()
    return files['zonem/lethal-sample.txt']
  `);
  assert.deepEqual(parseLethalSample(sample, target), { at: 270, id: 71, section: target.section,
    alive: false, hp: 0, deathTime: 171, overflow: false, hits: [91], terminalHits: [91], deaths: [91], items: [] });
  assert.equal(parseLethalSample(sample.replace('END\n', ''), target), undefined);
  assert.equal(parseLethalSample(sample.replace('END\n', 'i 77 bandage\ni 77 bandage\nEND\n'), target), undefined);
  assert.equal(parseLethalSample(sample, { ...target, id: 'e72_0001' }), undefined);
});

async function loopbackScenario(t, { earlyDeath = false } = {}) {
  const dir = fixtureDir(t);
  const path = (name) => join(dir, name);
  const read = (name) => existsSync(path(name)) ? readFileSync(path(name), 'utf8') : '';
  const write = (name, data) => writeFileSync(path(name), data);
  const simulation = connectSimulation(dir, 'l01_escape', { npcCombat: true });
  const report = {};
  const hits = [];
  let hp = 1, deathBy, bodyHasItem = true, seq = 0, seen = 0, armed = false, thirdAt;
  function population() {
    write('population-out.txt', `${++seq}\nn ${target.id} 0 0 0 0 ${hp} s ${target.section} actors/model -\nEND\n`);
  }
  function tick() {
    const targets = read('targets.txt').split('\n').filter((line) => /^[a-f0-9]{32} /.test(line));
    if (targets.length === 2) {
      write('target-status.txt', targets.map((row, i) => `${row.split(' ')[0]} ${91 + i} true 0 nil\n`).join(''));
    }
    const [serial, verb, , item, , , , key] = read('commands.txt').trim().split(' ');
    if (armed && +serial > seen) {
      seen = +serial;
      if (verb === 'hit') {
        const proxy = 91 + targets.findIndex((row) => row.startsWith(`${key} `));
        assert.ok(proxy === 91 || proxy === 92);
        if (!hp) {
          write('results.txt', `${serial} none\n`);
          population();
          thirdAt = undefined;
        } else {
          hits.push(proxy);
          hp = Math.max(0, Math.round((hp - 0.36) * 100) / 100);
          if (!hp) deathBy = proxy;
          write('results.txt', `${serial} hit\n`);
          if (hp || earlyDeath) population();
          else thirdAt = performance.now();
        }
      } else if (verb === 'inspect') {
        assert.equal(hp, 0);
        write('results.txt', `${serial} ${bodyHasItem ? 'list i-77-1,bandage,1,0.9,0' : 'none'}\n`);
      } else if (verb === 'claim') {
        assert.equal(item, 'i-77-1');
        assert.ok(bodyHasItem);
        bodyHasItem = false;
        write('results.txt', `${serial} item bandage 1 0.9 0\n`);
      }
    }
    if (thirdAt !== undefined && performance.now() - thirdAt > 350) {
      population();
      thirdAt = undefined;
    }
  }
  population();
  const timer = setInterval(tick, 24);
  try {
    const pending = runLethalScenario({ dbPath: path('world.sqlite'), simulation, geometry, plan, report,
      arm: () => { armed = true; }, proxyIds: () => findLethalProxies(dir, plan.lanes), mailbox: monitorLethalMailbox(dir),
      observe: () => ({ at: Math.floor(performance.now()), id: 71, section: target.section,
        alive: hp > 0, hp, deathTime: deathBy ? 550 : 0, overflow: false, hits: [...hits], deaths: deathBy ? [deathBy] : [],
        items: !hp && bodyHasItem ? [{ id: 77, section: 'bandage' }] : [] }),
      signal: AbortSignal.timeout(9000), timeout: 2500 });
    if (earlyDeath) await assert.rejects(pending, /no second native command/);
    else await pending;
    return report;
  } finally {
    clearInterval(timer);
    simulation.close();
  }
}

test('two live-style ammo admissions, two worker commands, one death and one independently verified receipt over TLS', async (t) => {
  const result = await loopbackScenario(t);
  assert.equal(result.passed, true);
  assert.deepEqual(result.calibration.map(({ role, hpAfter }) => [role, hpAfter]), [['alpha', 0.64], ['bravo', 0.28]]);
  assert.deepEqual(result.ammo.map(({ before, after, reserve }) => [before, after, reserve]), [[8, 6, 32], [8, 6, 32]]);
  assert.deepEqual(result.death.commands.map(({ result }) => result), ['hit', 'none']);
  const killer = Object.keys(result.proxies.keys).find((role) => result.proxies.keys[role] === result.death.commands[0].key);
  assert.deepEqual(result.death.callbacks, [result.proxies[killer]]);
  assert.equal(result.loot.engineId, 77);
  assert.ok(['alpha', 'bravo'].includes(result.loot.winner));
});

test('an early death snapshot preserves the death and loot evidence but fails the two-command gate', async (t) => {
  const result = await loopbackScenario(t, { earlyDeath: true });
  assert.equal(result.passed, false);
  assert.equal(result.death.dispatch, 'one-native-command');
  assert.equal(result.burst.shots.length, 2);
  assert.equal(result.loot.engineId, 77);
});
