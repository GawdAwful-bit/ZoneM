import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { controlledTrialPlan, createScheduleGate, gunmanEvidence, parseGunmanSample, planGunmanRanges,
  runGunmanRange, startControlledWorker } from '../harness/gunman-range.mjs';

const gunman = { id: 'e71_1', section: 'sim_default_bandit_0', kind: 's', hp: 1, held: 'wpn_ak74',
  x: 0, y: 0, z: 0, yaw: 0, target: '-' };
const rows = [gunman];
const previous = new Map([[gunman.id, gunman]]);
const ranges = [12, 30, 55];
const graph = { nearestNode: (point) => point, clearShot: () => true };

test('the native runner requires explicit opt-in before opening any supplied paths', async () => {
  await assert.rejects(runGunmanRange({}), /Use --live/);
});

test('choose all ranges on a common clear forward bearing of one stable stock gunman', () => {
  const result = planGunmanRanges(rows, previous, ranges, graph, 71);
  assert.equal(result.npc.id, gunman.id);
  assert.deepEqual(result.lanes.map(({ range, pose }) => [range, pose.z]), [[12, 12], [30, 30], [55, 55]]);
  assert.equal(planGunmanRanges(rows, previous, ranges, { ...graph, clearShot: (a, b) => Math.abs(a.z-b.z) < 20 }), undefined);
  assert.equal(planGunmanRanges([{ ...gunman, x: 1 }], previous, ranges, graph), undefined);
  assert.equal(planGunmanRanges([{ ...gunman, target: 'actor' }], previous, ranges, graph), undefined);
  assert.equal(planGunmanRanges(rows, previous, ranges, graph, 72), undefined);
  const military = { ...gunman, section: 'sim_default_military_0' };
  assert.equal(planGunmanRanges([military], previous, ranges, graph), undefined);
  assert.equal(planGunmanRanges([military], previous, ranges, graph, undefined, military.section)?.npc.section, military.section);
});

test('controlled trials interleave independent repeats and arm only after stock updates and requested light are live', () => {
  assert.deepEqual(controlledTrialPlan([12, 30], 2), [
    { repeat: 1, range: 12, lane: 0 }, { repeat: 1, range: 30, lane: 1 },
    { repeat: 2, range: 12, lane: 0 }, { repeat: 2, range: 30, lane: 1 },
  ]);
  assert.throws(() => controlledTrialPlan([12, 30], 4), /one to three/);
  const gate = createScheduleGate({ peerVision: true });
  const sample = (at, updates, updateAgeMs = 25) => ({ at, updates, updateAgeMs });
  assert.equal(gate(sample(200, 1), { light: false }), false);
  assert.equal(gate(sample(400, 2), { light: true }), false);
  assert.equal(gate(sample(600, 2), { light: true }), false);
  assert.equal(gate(sample(800, 3, 900), { light: true }), false);
  assert.equal(gate(sample(1000, 4), { light: true }), false);
  assert.equal(gate(sample(1200, 5), { light: true }), true);
  const stock = createScheduleGate({ peerVision: false });
  assert.equal(stock(sample(200, 1), { light: false }), false);
  assert.equal(stock(sample(400, 2), { light: false }), true);
});

test('full-active scheduling uses the existing worker flag and restores ambient configuration on failure', async () => {
  const keys = ['ZONEM_WORKER_ACTIVE_OBJECTS', 'ZONEM_WORKER_PEER_SCHEDULE', 'ZONEM_WORKER_PEER_LIGHT'];
  const initial = keys.map((name) => process.env[name]);
  const options = { peerVision: false };
  const sentinel = Error('mock start');
  await assert.rejects(startControlledWorker('simulated', options, true, async (game, actual) => {
    assert.equal(game, 'simulated');
    assert.equal(actual, options);
    assert.deepEqual(keys.map((name) => process.env[name]), ['1', '0', '0']);
    throw sentinel;
  }), (error) => error === sentinel);
  assert.deepEqual(keys.map((name) => process.env[name]), initial);
});

test('aim and return-fire evidence reject a charge, a different attacker, looking alone and disjoint samples', () => {
  const range = 55;
  const bullet = { selected: true, range: 54, cameraDistance: 100, dot: 0.999, observedMs: 2000 };
  const strike = { source: 71, type: 1, range: 53, cameraDistance: 101, frameAgeMs: 80, observedMs: 2320 };
  const base = { range, source: 71, frames: [{ distance: 54, cameraDistance: 100, selected: true, visible: true }], bullets: [bullet], strikes: [strike] };
  assert.equal(gunmanEvidence(base).outcome, 'aim-and-routed-hit');
  assert.equal(gunmanEvidence({ ...base, bullets: [] }).outcome, 'selected-without-projectile');
  assert.equal(gunmanEvidence({ ...base, bullets: [{ ...bullet, dot: 0.8 }] }).outcome, 'no-in-range-aimed-projectile');
  assert.equal(gunmanEvidence({ ...base, bullets: [{ ...bullet, range: 10 }] }).outcome, 'no-in-range-aimed-projectile');
  assert.equal(gunmanEvidence({ ...base, strikes: [{ ...strike, source: 72 }] }).outcome, 'aimed-without-routed-hit');
  assert.equal(gunmanEvidence({ ...base, strikes: [{ ...strike, frameAgeMs: 680 }] }).outcome, 'aimed-without-routed-hit');
  assert.equal(gunmanEvidence({ ...base, strikes: [{ ...strike, observedMs: 5000 }] }).outcome, 'no-overlapping-evidence');
  assert.equal(gunmanEvidence({ ...base, cameraMin: 120 }).passed, false);
});

test('Lua samples an attributed native bullet and preserves shooter, proxy and camera distances', async (t) => {
  const lua = await Lua.create();
  t.after(() => lua.global.close());
  lua.global.set('script', readFileSync(new URL('../harness/gunman-range.script', import.meta.url), 'utf8'));
  const sample = await lua.doString(String.raw`
    local watch, sample = 'zonem/gunman-range-watch.txt', 'zonem/gunman-range-sample.txt'
    local files = {[watch] = '71 sim_default_bandit_0 91\n'}
    local now, callbacks = 200, {}
    local function v(x,y,z)
      return {x=x,y=y,z=z,distance_to=function(a,b) return math.sqrt((a.x-b.x)^2+(a.y-b.y)^2+(a.z-b.z)^2) end}
    end
    local peer = {id=function() return 91 end, position=function() return v(0,0,30) end}
    local npc = {id=function() return 71 end, name=function() return 'original' end,
      section=function() return 'sim_default_bandit_0' end, alive=function() return true end,
      position=function() return v(0,0,0) end, see=function(_,who) assert(who==peer); return true end,
      best_enemy=function() return peer end, relation=function() return 2 end, memory_time=function() return 101 end}
    local wpn = {parent=function() return npc end,section=function() return 'wpn_ak74' end}
    local objects = {[71]=npc,[91]=peer,[123]=wpn}
    level={name=function() return 'l01_escape' end, object_by_id=function(id) return objects[id] end}
    db={actor={id=function() return 0 end}}
    game_object={enemy=2}
    function device() return {cam_pos=v(0,0,-150)} end
    function getFS() return {update_path=function(_,_,name) return name end} end
    function time_global() return now end
    function RegisterScriptCallback(name,callback) callbacks[name]=callback end
    io.open=function(file,mode)
      if mode=='rb' then return {read=function() return files[file] end, close=function() end} end
      return {write=function(_,data) files[file]=data end, close=function() end}
    end
    assert(loadstring(script))()
    on_game_start()
    callbacks.actor_on_update()
    now=250
    callbacks.npc_on_update(peer)
    callbacks.npc_on_update(npc)
    callbacks.npc_on_weapon_shot_start(npc)
    callbacks.bullet_on_init({parent_id=72,weapon_id=123,position=v(0,1.25,0),direction=v(0,0,1)})
    callbacks.bullet_on_init({parent_id=71,weapon_id=123,position=v(0,1.25,0),direction=v(0,0,1)})
    now=400
    callbacks.actor_on_update()
    return files[sample]
  `);
  assert.deepEqual(parseGunmanSample(sample, 71, 91), { at: 400, serial: 1, distance: 30, cameraDistance: 150,
    visible: true, selected: true, updates: 1, updateAgeMs: 150, shotStarts: 1, hostile: 1, remembered: 1,
    bullets: [{ serial: 1, at: 250, range: 30, cameraDistance: 150, dot: 1, selected: true, weapon: 'wpn_ak74' }] });
  assert.equal(parseGunmanSample(sample, 71, 92), undefined);
  assert.equal(parseGunmanSample(sample.replace('s 1 250', 's 2 250'), 71, 91), undefined);
  assert.equal(parseGunmanSample(sample.replace('END\n', ''), 71, 91), undefined);
});
