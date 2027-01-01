import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { controlledTrialPlan, createScheduleGate, gunmanEvidence, parseGunmanSample, planGunmanRanges, projectTargetPlane,
  runGunmanRange, startControlledWorker, summarizeAimDiagnostics } from '../harness/gunman-range.mjs';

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

test('target-plane projection separates signed horizontal offset from height above the native body', () => {
  const norm = Math.hypot(0.06, 0.03, 1);
  const launch = { start: [0, 2, 0], direction: [0.06/norm, 0.03/norm, 1/norm],
    targetRoot: [0, 1, 30], targetBody: [0.25, 2.5, 30] };
  const plane = projectTargetPlane(launch);
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(close(plane.horizontalOffsetM, 1.8));
  assert.ok(close(plane.heightAboveRootM, 1.9));
  assert.ok(close(plane.horizontalFromBodyM, 1.55));
  assert.ok(close(plane.heightFromBodyM, 0.4));
  assert.equal(projectTargetPlane({ ...launch, direction: [0, 0, -1] }), undefined);
  assert.equal(projectTargetPlane({ ...launch, direction: [0, 1, 0] }), undefined);
  assert.equal(projectTargetPlane({ ...launch, targetBody: undefined }).heightFromBodyM, undefined);
});

test('joins a native impact by projectile and weapon IDs without treating it or a straight ray as a routed hit', () => {
  const bullet = { serial: 1, at: 200, observedMs: 10, range: 30, cameraDistance: 100, selected: true, dot: 1,
    launch: { bulletId: 7, weaponId: 123 }, targetPlane: { horizontalOffsetM: 0, heightAboveRootM: 1.25 } };
  const impact = { serial: 1, at: 230, observedMs: 40, source: 71, target: 91, bulletId: 7, weaponId: 123 };
  const shots = { range: 30, source: 71, proxy: 91, bullets: [bullet], impacts: [impact], strikes: [] };
  assert.deepEqual(summarizeAimDiagnostics(shots).matches, [
    { shotSerial: 1, impactSerial: 1, bulletId: 7, nearbyRoutedStrikeSeqs: [] },
  ]);
  const strikes = [{ source: 71, type: 1, seq: 3, observedMs: 60 }, { source: 72, type: 1, seq: 4, observedMs: 60 },
    { source: 71, type: 1, seq: 5, observedMs: 1800 }];
  assert.deepEqual(summarizeAimDiagnostics({ ...shots, strikes }).matches[0].nearbyRoutedStrikeSeqs, [3]);
  assert.equal(summarizeAimDiagnostics({ ...shots, impacts: [{ ...impact, weaponId: 124 }] }).matches.length, 0);
  assert.equal(summarizeAimDiagnostics({ ...shots, impacts: [{ ...impact, target: 92 }] }).matches.length, 0);
  assert.equal(summarizeAimDiagnostics({ ...shots, impacts: [{ ...impact, at: 150 }] }).matches.length, 0);
  assert.equal(summarizeAimDiagnostics({ ...shots, bullets: [bullet, { ...bullet, serial: 2 }] }).matches.length, 0);
  assert.equal(gunmanEvidence({ ...shots, frames: [{ distance: 30, cameraDistance: 100, selected: true, visible: true }] }).passed, false);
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
    local peer = {id=function() return 91 end, name=function() return 'proxy' end, position=function() return v(0,0,30) end,
      alive=function() return true end, get_visual_name=function() return 'actors/model' end,
      get_bone_id=function() return 4 end, bone_position=function(_,bone,hud) assert(bone==4 and hud==false); return v(0,1.3,30) end}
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
    local original_impacts = 0
    function CBulletOnImpact(bullet)
      assert(bullet.bullet_id==7)
      original_impacts = original_impacts + 1
      return 'original result'
    end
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
    callbacks.bullet_on_init({parent_id=71,weapon_id=123,bullet_id=7,speed=650,position=v(0,1.25,0),direction=v(0,0,1)})
    now=300
    assert(CBulletOnImpact({parent_id=71,target_id=65535,weapon_id=123,bullet_id=7,position=v(0,1.3,30)})=='original result')
    assert(CBulletOnImpact({parent_id=72,target_id=91,weapon_id=123,bullet_id=7,position=v(0,1.3,30)})=='original result')
    assert(CBulletOnImpact({parent_id=71,target_id=91,weapon_id=123,bullet_id=7,element=4,position=v(0,1.3,30)})=='original result')
    assert(original_impacts==3)
    now=400
    callbacks.actor_on_update()
    return files[sample]
  `);
  assert.deepEqual(parseGunmanSample(sample, 71, 91), { at: 400, serial: 1, distance: 30, cameraDistance: 150,
    visible: true, selected: true, updates: 1, updateAgeMs: 150, shotStarts: 1, hostile: 1, remembered: 1,
    impactHook: true, impactSerial: 1, impacts: [{ serial: 1, at: 300, source: 71, target: 91, bulletId: 7,
      weaponId: 123, element: 4, position: [0, 1.3, 30] }],
    bullets: [{ serial: 1, at: 250, range: 30, cameraDistance: 150, dot: 1, selected: true, weapon: 'wpn_ak74',
      launch: { bulletId: 7, weaponId: 123, initialSpeed: 650, start: [0, 1.25, 0], direction: [0, 0, 1],
        targetRoot: [0, 0, 30], targetBody: [0, 1.3, 30] },
      targetPlane: { point: [0, 1.25, 30], horizontalOffsetM: 0, heightAboveRootM: 1.25,
        horizontalFromBodyM: 0, heightFromBodyM: 1.25-1.3 } }] });
  const legacy = sample.replace(/ i 1 1\n/, '\n').replace(/ g [^\n]+\n/, '\n').replace(/\ni [^\n]+/, '');
  assert.equal(parseGunmanSample(legacy, 71, 91).bullets[0].launch, undefined);
  const noSpeed = sample.replace(' g 7 123 650.000000 ', ' g 7 123 - ');
  assert.equal(parseGunmanSample(noSpeed, 71, 91).bullets[0].launch.initialSpeed, null);
  assert.equal(parseGunmanSample(sample, 71, 92), undefined);
  assert.equal(parseGunmanSample(sample.replace('s 1 250', 's 2 250'), 71, 91), undefined);
  assert.equal(parseGunmanSample(sample.replace('i 1 300 71 91', 'i 1 300 71 92'), 71, 91), undefined);
  assert.equal(parseGunmanSample(sample.replace('END\n', ''), 71, 91), undefined);
});
