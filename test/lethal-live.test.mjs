import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { allocateLethalRoot, findLethalProxies, monitorLethalMailbox, parseLethalSample,
  planCorpseApproach, planPairedApproach, planLethalLanes, runLethalLive, runLethalScenario } from '../harness/lethal-live.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { openWorld } from '../src/persistence.mjs';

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

test('corpse approach requires a reachable node with clear inspection geometry', () => {
  const pose = { x: 0, y: 0, z: 0 };
  const body = { x: 3.6, y: 0, z: 0 };
  const next = planCorpseApproach(pose, body, geometry);
  assert.ok(Math.hypot(next.x - body.x, next.z - body.z) <= 2.35);
  assert.equal(planCorpseApproach(pose, body, { ...geometry, allowsMovement: () => false }), undefined);
  assert.equal(planCorpseApproach(pose, body, { ...geometry, allows: () => false }), undefined);
});

test('two looters use different clear spots away from the inspection boundary', () => {
  const poses=[{x:0,y:0,z:0},{x:0,y:0,z:0}];
  const body={x:3.6,y:0,z:0};
  const [a,b]=planPairedApproach(poses,body,geometry);
  assert.ok(Math.hypot(a.x-b.x,a.z-b.z)>=0.8);
  for (const p of [a,b]) assert.ok(Math.hypot(p.x-body.x,p.z-body.z)<=1.75);
  const oneSpot={...geometry,nearestNode:()=>({x:2.1,y:0,z:0})};
  assert.equal(planPairedApproach(poses,body,oneSpot),undefined);
  assert.equal(planPairedApproach(poses,body,{...geometry,allows:()=>false}),undefined);
});

test('an elevated body admits a walkable floor approach without extending reach', () => {
  const actor = {x:0, y:0, z:0};
  const body = {x:3.3, y:0.66, z:0};
  const floor = {...geometry, nearestNode(point, limits) {
    return Math.abs(point.y) <= limits.maxVertical ? {...point,y:0} : undefined;
  }};
  const next = planCorpseApproach(actor,body,floor);
  assert.equal(next.y,0);
  assert.ok(Math.hypot(next.x-body.x,next.y-body.y,next.z-body.z)<=2.35);
  assert.equal(planCorpseApproach(actor,{...body,y:2.5},floor),undefined);
  assert.equal(planCorpseApproach(actor,body,{...floor,allowsMovement:()=>false}),undefined);
  assert.equal(planCorpseApproach(actor,body,{...floor,allows:()=>false}),undefined);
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

test('the Lua restore observer ignores an earlier boot and detects a resurrected ALife item', async (t) => {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.global.set('source', readFileSync(new URL('../harness/lethal-live.script', import.meta.url), 'utf8'));
  const epoch = '2'.padStart(29, '0');
  lua.global.set('epoch', epoch);
  const response = await lua.doString(String.raw`
    local earlier = string.rep('0',28)..'1'
    local watch, result = 'zonem/lethal-watch.txt', 'zonem/lethal-sample.txt'
    local files = {['zonem/worker-epoch.txt']=epoch..'\n', [watch]='restore '..earlier..' 71 sim_default_stalker_0 77 bandage\n'}
    local callbacks, now, duplicate = {}, 90, true
    local body = {health=0, id=function() return 71 end, section=function() return 'sim_default_stalker_0' end,
      name=function() return 'same-corpse' end, alive=function() return false end, death_time=function() return 41 end,
      iterate_inventory=function() end}
    db={actor={id=function() return 0 end}}
    level={name=function() return 'l01_escape' end, object_by_id=function(id) assert(id==71); return body end}
    function alife_object(id)
      assert(id==77)
      if duplicate then return {section_name=function() return 'bandage' end} end
    end
    function RegisterScriptCallback(event,callback) callbacks[event]=callback end
    function time_global() return now end
    function getFS() return {update_path=function(_,_,name) return name end} end
    io.open=function(name,mode)
      if mode=='rb' then return {read=function() return files[name] end, close=function() end} end
      return {write=function(_,data) files[name]=data end, close=function() end}
    end
    assert(loadstring(source))()
    on_game_start()
    callbacks.actor_on_update()
    assert(not files[result])
    files[watch]='restore '..epoch..' 71 sim_default_stalker_0 77 bandage\n'
    now=180
    callbacks.actor_on_update()
    assert(files[result]:find('r 77 1',1,true))
    duplicate,now=false,270
    callbacks.actor_on_update()
    return files[result]
  `);
  assert.equal(parseLethalSample(response, target, '1'.padStart(29, '0')), undefined);
  const observation = parseLethalSample(response, target, epoch);
  assert.equal(observation.deathTime, 41);
  assert.deepEqual(observation.released, { id: 77, present: false });
  assert.deepEqual(observation.deaths, []);
});

async function loopbackScenario(t, { earlyDeath = false, receipts = false, duplicate = false, doubleCredit = false,
  drift = false, inspectDelay = 0 } = {}) {
  const dir = fixtureDir(t);
  const dbPath = join(dir, 'world.sqlite');
  const game = join(dir, 'worker');
  const saves = join(game, 'appdata', 'zonem_saves');
  const path = (name) => join(game, 'appdata', 'zonem', name);
  mkdirSync(saves, { recursive: true });
  mkdirSync(path(''), { recursive: true });
  const read = (name) => existsSync(path(name)) ? readFileSync(path(name), 'utf8') : '';
  const write = (name, data) => writeFileSync(path(name), data);
  const level = 'l01_escape';
  const epoch1 = '1'.padStart(29, '0');
  const epoch2 = '2'.padStart(29, '0');
  let runtime, simulation, binding, epoch, journal, checkpoint;
  const report = {};
  const hits = [];
  let hp = 1, deathBy, bodyHasItem = true, seq = 0, seen = 0, armed = false, waitingForSecond = false;
  let lastPublished = -Infinity, inspection, inspectionCount = 0;
  function population() {
    const x = !hp && drift ? (epoch === epoch2 ? -4.2 : -2.1) : 0;
    write('population-out.txt', `${++seq}\nn ${target.id} ${x} 0 0 0 ${hp} s ${target.section} actors/model -\nEND\n`);
    lastPublished = performance.now();
  }
  function tick() {
    if (inspection && performance.now() >= inspection.at) {
      write('results.txt', inspection.result);
      inspection = undefined;
    }
    const targets = read('targets.txt').split('\n').filter((line) => /^[a-f0-9]{32} /.test(line));
    if (targets.length === 2) {
      write('target-status.txt', targets.map((row, i) => `${row.split(' ')[0]} ${91 + i} true 0 nil\n`).join(''));
    }
    const [serial, verb, body, item, variant, commandEpoch, , key] = read('commands.txt').trim().split(' ');
    if (armed && +serial > seen) {
      // Control worker events by the real scene admissions, independent of TLS
      // scheduling. In the early-death branch, publish death before dispatch #2.
      if (verb === 'hit' && report.burst && !report.burst.shots.every((shot) =>
        report.admissions.some((row) => row.role === shot.role && row.seq === shot.seq))) return;
      seen = +serial;
      if (verb === 'hit') {
        const proxy = 91 + targets.findIndex((row) => row.startsWith(`${key} `));
        assert.ok(proxy === 91 || proxy === 92);
        if (!hp) {
          write('results.txt', `${serial} none\n`);
          population();
          waitingForSecond = false;
        } else {
          hits.push(proxy);
          hp = Math.max(0, Math.round((hp - 0.36) * 100) / 100);
          if (!hp) deathBy = proxy;
          write('results.txt', `${serial} hit\n`);
          if (hp || earlyDeath) population();
          else waitingForSecond = true;
        }
      } else if (verb === 'inspect') {
        assert.equal(hp, 0);
        assert.ok(!inspection);
        const result = `${serial} ${bodyHasItem ? 'list i-77-1,bandage,1,0.9,0' : 'none'}\n`;
        if (inspectDelay && inspectionCount++ === 0) inspection = { at: performance.now() + inspectDelay, result };
        else write('results.txt', result);
      } else if (verb === 'claim') {
        assert.equal(item, 'i-77-1');
        assert.ok(bodyHasItem);
        bodyHasItem = false;
        if (receipts) {
          assert.equal(variant, 'receipt-v1');
          assert.equal(commandEpoch, epoch);
          const [reservation] = journal.list();
          assert.equal(reservation.sequence, +serial);
          assert.equal(reservation.target, body);
          assert.equal(reservation.token, item);
        }
        write('results.txt', `${receipts ? `${serial} attempt-v1 ${epoch} ${body} ${item}\n` : ''}${serial} item bandage 1 0.9 0\n`);
      }
    }
    if (!waitingForSecond && performance.now() - lastPublished > 225) population();
  }
  function open(bootEpoch) {
    if (receipts) {
      runtime = openManagedReceiptRuntime(dbPath);
      binding = runtime.forWorker(level, game);
      assert.equal(binding.workerOptions.recoverReceipts({ dir: path(''), level, checkpoint }), true);
      for (const file of ['commands.txt', 'results.txt', 'targets.txt', 'target-status.txt']) rmSync(path(file), { force: true });
      assert.equal(binding.workerOptions.authorizeBoot({ level, epoch: bootEpoch }), true);
      epoch = bootEpoch;
      const options = binding.simulationOptions({ dir: path(''), receiptEpoch: epoch });
      journal = options.receiptJournal;
      write('worker-epoch.txt', epoch + '\n');
      write('worker-level.txt', level + '\n');
      simulation = runtime.bindSimulation(connectSimulation(path(''), level, { npcCombat: true, ...options }));
    } else simulation = connectSimulation(path(''), level, { npcCombat: true });
  }
  function stop() {
    simulation?.close();
    simulation = undefined;
    if (!runtime) return;
    try {
      const stem = `zonem_${level}_${epoch.padStart(32, '0')}`;
      writeFileSync(join(saves, `zonem-${level}.json`), JSON.stringify({ level, stem, companion: {} }));
      write('quit.txt', `save ${stem}\n`);
      write('worker-saved.txt', `${stem} marshal\n`);
      binding.sealShutdown({ dir: path(''), receiptEpoch: epoch, child: { exitCode: 0, signalCode: null } });
      checkpoint = { stem, marshaled: true };
    } finally {
      runtime.close();
      runtime = undefined;
    }
  }
  function observe() {
    const restored = epoch === epoch2;
    return { at: Math.floor(performance.now()), id: 71, section: target.section, alive: hp > 0, hp,
      deathTime: deathBy ? 550 : 0, overflow: false, hits: restored ? [] : [...hits], deaths: deathBy && !restored ? [deathBy] : [],
      items: !hp && bodyHasItem ? [{ id: 77, section: 'bandage' }] : [], ...(epoch && { epoch }),
      ...(restored && { released: { id: 77, present: duplicate } }) };
  }
  open(epoch1);
  population();
  const timer = setInterval(tick, 24);
  try {
    const managed = receipts ? { epoch, journal, restart() {
      stop();
      open(epoch2);
      if (doubleCredit) {
        const db = new DatabaseSync(dbPath);
        try {
          const { owner, ...original } = report.receiptRecovery.grant;
          openWorld(db).confirmLoot(owner, { ...original, id: randomUUID() });
        } finally { db.close(); }
      }
      seen = 0;
      inspectionCount = 0;
      population();
      return { simulation, epoch, journal, mailbox: monitorLethalMailbox(path('')), observe };
    } } : undefined;
    const pending = runLethalScenario({ dbPath, simulation, geometry, plan, report, managed,
      arm: () => { armed = true; }, proxyIds: () => findLethalProxies(path(''), plan.lanes),
      mailbox: monitorLethalMailbox(path('')), observe, signal: AbortSignal.timeout(25000), timeout: 7000,
      enforceBurstTiming: false });
    if (earlyDeath) await assert.rejects(pending, /no second native command/);
    else if (duplicate) await assert.rejects(pending, /claimed object still exists/);
    else if (doubleCredit) await assert.rejects(pending, /second world receipt or inventory grant/);
    else await pending;
    return report;
  } finally {
    clearInterval(timer);
    stop();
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
  assert.equal(result.burst.timingEnforced, false);
  assert.ok(Number.isFinite(result.burst.admissionSkewMs));
  assert.equal(result.admissions.filter(({ role, seq, target: victim }) => victim === target.id &&
    result.burst.shots.some((shot) => shot.role === role && shot.seq === seq)).length, 2);
  assert.equal(result.loot.engineId, 77);
});

test('a real managed journal settles one raced claim and rejects both stale claims after a sealed reboot', async (t) => {
  const result = await loopbackScenario(t, { receipts: true });
  assert.equal(result.passed, true);
  assert.equal(result.loot.command.receiptReply.kind, 'item');
  const recovery = result.receiptRecovery;
  assert.notEqual(recovery.restoredEpoch, recovery.originalEpoch);
  assert.deepEqual(recovery.restoredNativeCorpse.released, { id: 77, present: false });
  assert.equal(recovery.grant.id, result.loot.receipt);
  assert.deepEqual(recovery.staleClaimsRejected, ['alpha', 'bravo']);
  assert.deepEqual(recovery.commands.map(({ type }) => type), ['inspect', 'inspect']);
});

test('a shifted corpse and slow first list still produce two independent inspections on both boots', async (t) => {
  const result = await loopbackScenario(t, { receipts: true, drift: true, inspectDelay: 1700 });
  assert.equal(result.passed, true);
  for (const entries of [result.inspections.original, result.inspections.restored]) {
    assert.ok(entries.some(({ steps }) => steps[0].range > 3));
    assert.ok(entries.some(({ steps }) => steps.some(({ move }) => move?.ack === 1)));
    assert.ok(entries.every(({ sentFrom }) => sentFrom.range <= 2.35 && sentFrom.clear));
    assert.ok(entries[1].revision > entries[0].revision);
  }
  assert.equal(result.commands.filter(({ type }) => type === 'claim').length, 1);
  assert.deepEqual(result.receiptRecovery.staleClaimsRejected, ['alpha', 'bravo']);
});

test('managed restore fails if the claimed native item reappears in the ALife registry', async (t) => {
  const result = await loopbackScenario(t, { receipts: true, duplicate: true });
  assert.equal(result.passed, false);
  assert.ok(result.loot.receipt);
  assert.equal(result.receiptRecovery.staleClaimsRejected, undefined);
  assert.equal(result.receiptRecovery.restoredNativeCorpse.released.present, true);
});

test('managed restore fails on a second persisted grant even if both stale claims are refused', async (t) => {
  const result = await loopbackScenario(t, { receipts: true, doubleCredit: true });
  assert.equal(result.passed, false);
  assert.deepEqual(result.receiptRecovery.staleClaimsRejected, ['alpha', 'bravo']);
});
