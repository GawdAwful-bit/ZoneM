import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { planGatedPortalBatch, readGatedPortalBatch } from '../harness/portal-gated-batch-plan.mjs';
import { trackGatedPortalBatch } from '../harness/portal-gated-batch-trace.mjs';
import { stageGatedPortalBatch } from '../harness/portal-gated-batch.mjs';

const cordon = 'l01_escape', darkscape = 'k01_darkscape';
const tag = 'b'.repeat(32);
const forward = 'esc_space_restrictor_to_darkscape_1', back = 'ds_space_restrictor_to_escape';

function fixture() {
  const scripted = [[forward, cordon, darkscape, 1385], [back, darkscape, cordon, 621]].map(([id, from, to, gameVertexId]) => ({
    id, from, to, changer: `${id}_changer`, silent: true, lookup: 'passed', geometryStatus: 'passed',
    trigger: { x: 10, y: 0, z: 0 }, handoff: { x: 14, y: 0, z: 0 },
    arrival: { level: to, x: 30, y: 0, z: 0, gameVertexId, levelVertexId: 45 },
  }));
  return {
    audit: { ok: true, complete: true, version: 1, levels: { [cordon]: {}, [darkscape]: {} }, scripted,
      native: scripted.map(({ id, from, changer, arrival }) => ({ name: changer, routes: [id], source: { level: from }, arrival,
        status: 'cross-map', geometryStatus: 'passed', silent: true, serializedEnabled: true, angles: { x: 0, y: 0, z: 0 } })) },
    gates: { groups: ['general'], routes: new Map(scripted.map(({ id, from, to }) => [id, { from, to, groups: ['general'] }])) },
    sections: new Map(scripted.map(({ id }) => [id, new Map([['enable', 'true'], ['path', `${id}_drop`]])])),
  };
}

test('plans the requested stock pair and rejects a missing or ambiguous prerequisite before staging', () => {
  const inputs = fixture();
  assert.deepEqual(planGatedPortalBatch(inputs).legs.map(({ id }) => id), [forward, back]);
  inputs.audit.native.push({ ...inputs.audit.native[0], routes: [] });
  assert.throws(() => planGatedPortalBatch({ ...inputs, requested: [forward] }), /verified default discovery/);
  const blocked = fixture();
  blocked.sections.get(back).set('enable', '{+story_flag} true, false');
  assert.throws(() => planGatedPortalBatch({ ...blocked, requested: [forward] }), /No bounded stock round trip/);
});

test('offline stock plan covers the connected defaults and distinguishes the remaining gaps',
  { skip: !existsSync('.local/portal-batch/combined-coverage.json') }, () => {
    const inputs = { audit: '.local/portal-batch/combined-coverage.json', portalDir: '.local/mapdata8', unpacker: '.local/unpacker' };
    const tour = readGatedPortalBatch(inputs);
    assert.equal(tour.targetCount, 28);
    assert.equal(tour.legs.length, 32);
    assert.equal(tour.gaps.length, 4);
    assert.equal(tour.legs.at(-1).to, cordon);
    assert.deepEqual(readGatedPortalBatch({ ...inputs, requested: [forward, back] }).legs.map(({ id }) => id), [forward, back]);
  });

function lines(leg) {
  return [`actor 100 ${leg.from} 0 8 0 0`, `actor 400 ${leg.from} 0 9 0 0`,
    `prompt 460 ${leg.from} ${leg.id} confirm 0 stalker 10 0 0`,
    `prereq 460 ${leg.from} ${leg.id} 14 0 0`, `gate 461 ${leg.from} ${leg.id} 1`,
    `confirm 500 ${leg.from} ${leg.id}`, `packet 3600 ${leg.from} ${leg.id} ${leg.arrival.gameVertexId} 45 14 0 0 30 0 0 0`,
    `actor 20 ${leg.to} 0 30 0 0`, `actor 320 ${leg.to} 0 30.04 0 0`, `actor 620 ${leg.to} 0 30.05 0 0`];
}

test('commits only settled native legs and stops at the first failed stock gate', () => {
  const plan = planGatedPortalBatch(fixture());
  const good = trackGatedPortalBatch(plan, tag);
  const feed = (tracker, rows) => rows.forEach((line) => tracker.ingest(`portal-gated-v1 ${tag} ${line}`));
  feed(good, plan.legs.flatMap(lines));
  assert.equal(good.report().ok, true);
  assert.equal(good.report().targetsPassed, 2);

  const failed = trackGatedPortalBatch(plan, tag);
  feed(failed, lines(plan.legs[0]).map((line) => line.startsWith('gate ') ? line.replace(/ 1$/, ' 0') : line));
  assert.match(failed.report().error, /Stock default discovery did not pass/);
  assert.deepEqual(failed.report().results.map(({ status }) => status), ['failed', 'not-run']);

  const large = structuredClone(plan);
  large.legs[0].trigger = { x:10,y:13,z:0 };
  for (const [suffix, passes] of [['',false],[' 10 13 0',true],[' 10 12 0',false]]) {
    const check = trackGatedPortalBatch(large,tag);
    feed(check,lines(large.legs[0]).map(row => row.startsWith('prereq ') ? row + suffix : row));
    assert.equal(check.report().completed, Number(passes));
    assert.equal(!!check.report().error, !passes);
  }

  const wrongPacket = trackGatedPortalBatch(plan, tag);
  feed(wrongPacket, lines(plan.legs[0]).map((line) => line.replace('1385 45', '1386 45')));
  assert.match(wrongPacket.report().error, /Unexpected native packet/);
  assert.equal(wrongPacket.report().completed, 0);
});

test('stages a new observer and keeps native vector returns and stock callbacks intact', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'portal-gated-batch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'stage');
  const manifest = stageGatedPortalBatch(work, planGatedPortalBatch(fixture()));
  assert.throws(() => stageGatedPortalBatch(work, manifest.plan), { code: 'EEXIST' });
  const source = readFileSync(join(work, 'gamedata', 'scripts', 'zonem_portal_gated_batch.script'), 'utf8');
  assert.doesNotMatch(source, /change_level_now|set_actor_position|save_var/);
  const lua = await Lua.create();
  try {
    lua.ctx.source = source;
    await lua.doString(String.raw`
      local callbacks, log, cursor = {}, {}, 2
      local originalPrompts, originalPackets = 0, 0
      function level_name() return 'l01_escape' end
      level = { name = level_name }
      function time_global() return 100 end
      function getFS() return {update_path=function(_,_,leaf) return leaf end} end
      io.open = function()
        return {write=function(_,...) log[#log+1]=table.concat({...}) end,close=function() end}
      end
      function RegisterScriptCallback(name, fn) callbacks[name] = fn end
      local id = 'esc_space_restrictor_to_darkscape_1'
      local changer = {name=function() return id..'_changer' end,is_level_changer_enabled=function() return true end}
      db = {actor={position=function() return {x=14,y=0,z=0} end},storage={{object=changer}}}
      function patrol() return {point=function() return {x=14,y=0,z=0} end} end
      function ini_file() return {r_string_ex=function(_,_,key)
        if key=='enable' then return 'true' end
        if key=='path' then return id..'_drop' end
      end} end
      local restriction = {position=function() return {x=10,y=0,z=0} end,inside=function(_,p) return p.x==14 end,
        name=function() return id end,id=function() return 300 end,spawn_ini=function()
        return {r_string_ex=function() return 'scripts\\sr_teleport_logic.ltx' end}
      end}
      mlr_utils = {load_var=function() return 'stalker' end}
      alife_storage_manager = {get_state=function() return {} end}
      txr_routes = {scan_route=function() return true end}
      xr_effects = {sr_teleport=function(_, npc)
        assert(npc == restriction and txr_routes.scan_route(id))
        originalPrompts = originalPrompts + 1
      end}
      CALifeUpdateManager__on_before_change_level = function(packet)
        assert(packet:r_tell() == 2)
        originalPackets = originalPackets + 1
      end
      assert(loadstring(source))(); on_game_start()
      xr_effects.sr_teleport(db.actor, restriction)
      callbacks.on_before_level_changing()
      local packet = {r_tell=function()return cursor end,r_seek=function(_,to)cursor=to end,
        r_u16=function()cursor=cursor+2;return 1385 end,r_u32=function()cursor=cursor+4;return 45 end,
        r_vec3=function()
          cursor=cursor+12
          if cursor==20 then return {x=30,y=0,z=0} end
          return {x=0,y=0,z=0}
        end}
      CALifeUpdateManager__on_before_change_level(packet)
      assert(originalPrompts == 1 and originalPackets == 1)
      assert(#log == 5 and log[3]:find('gate 100 l01_escape',1,true))
      assert(log[5]:find('1385 45',1,true) and log[5]:find('30.00000000',1,true))
    `);
  } finally { lua.global.close(); }
});
