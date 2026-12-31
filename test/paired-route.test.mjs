import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { defaultPair, planPairedRoute, readPairedRoutePlan } from '../harness/paired-route-plan.mjs';
import { createPairedRouteBridgeObserver, parsePairedRouteNative, verifyPairedRouteBridge, verifyPairedRouteNative } from '../harness/paired-route-trace.mjs';
import { stagePairedRoute } from '../harness/paired-route.mjs';

const tag = 'e'.repeat(32);
const cordon = 'l01_escape', darkscape = 'k01_darkscape';
const pose = (level, x) => ({ level, x, y: 0, z: 0, yaw: 0, levelVertexId: 45, gameVertexId: 345 });

function fixture() {
  const scripted = defaultPair.map((id, index) => {
    const [from, to] = index === 0 ? [cordon, darkscape] : [darkscape, cordon];
    return { id, from, to, silent: true, changer: `changer_${index}`, trigger: pose(from, 10), handoff: pose(from, 14),
      arrival: pose(to, 30), lookup: 'passed', geometryStatus: 'passed' };
  });
  const native = scripted.map(({ id }) => ({ routes: [id], status: 'cross-map', geometryStatus: 'passed',
    serializedEnabled: true, angles: { x: 0, y: 0, z: 0 } }));
  return { audit: { version: 1, ok: true, complete: true, scripted, native },
    gates: { routes: new Map(scripted.map(({ id, from, to }) => [id, { from, to, groups: ['general'] }])), groups: ['general', 'monolith'] },
    settings: new Map(defaultPair.map((id, index) => [id, new Map([['path', `drop_${index}`], ['enable', 'true']])])) };
}

test('plans reciprocal stock confirmations with an ordered separation and reunion on each map', () => {
  const inputs = fixture();
  const plan = planPairedRoute(inputs);
  assert.deepEqual(plan.workers.map(({ level, label, startup }) => [level, label, startup]),
    [[cordon, 'rookie_village', 'stock-location'], [darkscape, 'dasc_sawwill', 'stock-location']]);
  assert.deepEqual(plan.order.map(({ role, level }) => [role, level]),
    [['alpha', darkscape], ['bravo', darkscape], ['alpha', cordon], ['bravo', cordon]]);
  inputs.gates.routes.get(defaultPair[1]).groups = ['monolith'];
  assert.throws(() => planPairedRoute(inputs), /default discovery/);
});

const audit = join('.local', 'portal-batch', 'combined-coverage.json');
test('the pinned offline stock audit supplies both Darkscape directions without reading a game directory',
  { skip: !existsSync(audit) }, () => {
    const plan = readPairedRoutePlan({ audit, portalDir: '.local/mapdata8', unpacker: '.local/unpacker' });
    assert.deepEqual(plan.legs.map(({ arrival }) => [arrival.gameVertexId, arrival.levelVertexId]), [[1385, 1519], [621, 617140]]);
    assert.deepEqual(plan.legs.map(({ path }) => path), ['esc_space_restrictor_to_darkscape_drop', 'ds_space_restrictor_to_escape_drop']);
  });

test('staging creates only new tagged sidecars and refuses to overwrite a prior pair', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'paired-route-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'new-pair');
  const plan = planPairedRoute(fixture());
  const { tag } = stagePairedRoute(target, plan);
  for (const role of ['alpha', 'bravo']) {
    const overlay = readFileSync(join(target, role, 'gamedata', 'scripts', 'zonem_paired_route_probe.script'), 'utf8');
    assert.match(overlay, new RegExp(`'${tag}', '${role}'`));
    assert.doesNotMatch(overlay, /change_level_now|actor:set_actor_position/);
  }
  assert.throws(() => stagePairedRoute(target, plan), { code: 'EEXIST' });
});

function nativeTrace(plan, role) {
  const lines = plan.legs.flatMap((leg) => [
    `actor 100 ${leg.from} 0 8 0 0`, `actor 400 ${leg.from} 0 9 0 0`,
    `prompt 460 ${leg.from} ${leg.id} confirm 0 stalker 10 0 0`, `confirm 500 ${leg.from} ${leg.id}`,
    `packet 3600 ${leg.from} ${leg.id} 345 45 14 0 0 30 0 0 0`,
    `actor 20 ${leg.to} 0 30 0 0`, `actor 300 ${leg.to} 0 30.04 0 0`, `actor 560 ${leg.to} 0 30.05 0 0`,
  ]);
  return lines.map((line) => `paired-route-v1 ${tag} ${role} ${line}\n`).join('');
}

test('rejects missing stock confirmation, forced discovery and the wrong changer packet', () => {
  const plan = planPairedRoute(fixture());
  const text = nativeTrace(plan, 'alpha');
  const verify = (input) => verifyPairedRouteNative(parsePairedRouteNative(input, tag, 'alpha'), plan, 'alpha');
  assert.deepEqual(verify(text).map(({ arrival }) => arrival.level), [darkscape, cordon]);
  assert.equal(verify(`paired-route-v1 ${tag} alpha actor 8 fake_start 0 0 0 0\n${text}`).length, 2);
  assert.throws(() => verify(text.replace('confirm 0 stalker', 'confirm 1 stalker')), /enabled stock confirmation/);
  assert.throws(() => verify(text.replace('345 45', '15 45')), /packet differs/);
  assert.throws(() => verify(text.replace(/^.* confirm 500 .*\n/m, '')), /incomplete/);
  assert.throws(() => verify(text.replace('400 l01_escape 0 9', '400 l01_escape 0 -50')), /sampled approach/);
});

test('projects private bridge events and requires the ordered authoritative arrivals and peer visibility', () => {
  const plan = planPairedRoute(fixture());
  const records = [];
  const observe = createPairedRouteBridgeObserver(tag, (event) => records.push(event));
  const maps = { alpha: cordon, bravo: cordon };
  for (const role of ['alpha', 'bravo']) observe(role, { type: 'welcome', id: role, worldId: 'test-world', token: 'do-not-record', spawn: pose(cordon, 0) });
  let tick = 0;
  function views() {
    for (const [role, peer] of [['alpha', 'bravo'], ['bravo', 'alpha']]) {
      observe(role, { type: 'state', tick: ++tick, players: maps.alpha === maps.bravo ? [{ id: peer }] : [] });
    }
  }
  views();
  for (const { role, id, level } of plan.order) {
    observe(role, { type: 'zone', accepted: true, spawn: plan.legs.find((leg) => leg.id === id).arrival });
    maps[role] = level;
    views();
  }
  function verify(rows) {
    return verifyPairedRouteBridge(rows.map((row) => JSON.stringify(row)).join('\n'), tag, plan);
  }
  assert.deepEqual(verify(records), { accepted: 4, welcomes: 2, separatePhases: 2, reunionPhases: 2 });
  assert.ok(!JSON.stringify(records).includes('do-not-record'));
  const wrong = structuredClone(records);
  wrong.find(({ type }) => type === 'zone').spawn.gameVertexId++;
  assert.throws(() => verify(wrong), /authored landing/);
  const missing = records.filter(({ type, players }) => type !== 'view' || players.length).map((row, index) => ({ ...row, seq: index + 1 }));
  assert.throws(() => verify(missing), /separation view/);
});

test('Lua sidecar leaves the stock prompt and packet processing in charge', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.probe = readFileSync(new URL('../harness/paired-route.script', import.meta.url), 'utf8')
      .replace('__PAIR_TAG__', tag).replace('__PAIR_ROLE__', 'alpha');
    await lua.doString(String.raw`
      local log, countPrompt, countPacket = {}, 0, 0
      local cb = {}
      function getFS() return {update_path=function(_,_,path) return path end} end
      io.open = function(path, mode)
        assert(path == 'zonem/paired-route-alpha.txt' and mode == 'ab')
        return {write=function(_, ...) log[#log+1]=table.concat({...}) end, close=function() end}
      end
      function time_global() return 250 end
      function level_name() return 'l01_escape' end
      function device() return { precache_frame = 0 } end
      function vector() return {} end
      level = {name=level_name}
      db = {actor={alive=function() return true end, id=function() return 0 end, position=function() return {x=10,y=0,z=0} end}}
      mlr_utils = {load_var=function() return 'stalker' end}
      alife_storage_manager = {get_state=function() return {} end}
      xr_effects = {sr_teleport=function() countPrompt = countPrompt + 1; return 'stock prompt' end}
      CALifeUpdateManager__on_before_change_level = function(packet)
        assert(packet:r_tell() == 2)
        countPacket = countPacket + 1
        return 'stock packet'
      end
      function RegisterScriptCallback(event, func) cb[event] = func end
      assert(loadstring(probe))()
      on_game_start()
      cb.actor_on_update()
      assert(xr_effects.sr_teleport(db.actor,{id=function() return 15300 end,
        name=function() return 'esc_space_restrictor_to_darkscape_1' end}) == 'stock prompt')
      cb.on_before_level_changing()
      local cursor = 2
      local packet = {r_tell=function() return cursor end, r_seek=function(_,n) cursor=n end,
        r_u16=function() cursor=cursor+2;return 1385 end, r_u32=function() cursor=cursor+4;return 1519 end,
        r_vec3=function(_,out) cursor=cursor+12;out.x,out.y,out.z=2,3,0 end}
      assert(CALifeUpdateManager__on_before_change_level(packet) == 'stock packet')
      assert(countPrompt == 1 and countPacket == 1 and #log == 4)
      assert(log[2]:find('confirm 0 stalker',1,true))
      assert(log[4]:find('1385 1519',1,true))
    `);
  } finally {
    lua.global.close();
  }
});
