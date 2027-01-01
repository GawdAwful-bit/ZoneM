import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { readGatedPortalBatch } from '../harness/portal-gated-batch-plan.mjs';
import { renderGatedPortalDriver } from '../harness/portal-gated-drive.mjs';

const ids = ['esc_space_restrictor_to_darkscape_1', 'ds_space_restrictor_to_escape'];
const maps = ['l01_escape', 'k01_darkscape'];
const tag = 'c'.repeat(32);
const audit = '.local/portal-batch/combined-coverage.json';

function fixture() {
  return { tag, plan: { knownFactions: ['general'], legs: ids.map((id, i) => ({
    id, from: maps[i], to: maps[1 - i], changer: `changer_${i + 1}`, path: `drop_${i + 1}`,
    trigger: { x: 0, y: 0, z: 0 }, handoff: { x: 2, y: 0, z: 0 }, gate: { groups: ['general'] },
  })) } };
}

test('stages only the audited stock Darkscape round trip', { skip: !existsSync(audit) }, () => {
  const plan = readGatedPortalBatch({ audit, portalDir: '.local/mapdata8', unpacker: '.local/unpacker', requested: ids });
  assert.deepEqual(plan.legs.map(({ id, from, to }) => [id, from, to]), [[ids[0], ...maps], [ids[1], maps[1], maps[0]]]);
  const source = renderGatedPortalDriver({ tag, plan });
  assert.doesNotMatch(source, /__DRIVE_|change_level_now|level\.send|OnMsgOk|save_var/);
  for (const { id, changer, path } of plan.legs) {
    for (const name of [id, changer, path]) assert.ok(source.includes(`"${name}"`));
  }
});

test('batch mode requires a continuous bounded itinerary and sequential step numbers', () => {
  const manifest = fixture();
  manifest.requested = [];
  const plan = manifest.plan;
  plan.version = 1;
  plan.start = 'l01_escape';
  plan.legs = Array.from({length:32},(_,i) => ({...plan.legs[i % 2],step:i+1,target:i<2}));
  assert.equal(renderGatedPortalDriver(manifest).match(/trigger = /g).length,32);
  manifest.requested = [...ids].reverse();
  assert.throws(() => renderGatedPortalDriver(manifest), /requested directions/);
  manifest.requested = [...ids];
  const original = plan.legs[11];
  for (const change of [{step:10},{from:'l02_garbage'},{to:'l02_garbage'}]) {
    plan.legs[11] = {...original,...change};
    assert.throws(() => renderGatedPortalDriver(manifest),/continuous/);
  }
  plan.legs[11] = original;
  plan.legs.pop();
  assert.throws(() => renderGatedPortalDriver(manifest),/continuous/);
});

test('rejects a different itinerary and unsafe interpolation', () => {
  const manifest = fixture();
  manifest.plan.legs.reverse();
  assert.throws(() => renderGatedPortalDriver(manifest), /stock Darkscape round trip/);
  manifest.plan.legs.reverse();
  manifest.plan.legs[0].path += '"';
  assert.throws(() => renderGatedPortalDriver(manifest), /Invalid stock route token/);
});

for (const mode of ['accepted', 'closed', 'discovered-only', 'missing-dialog', 'wrong-handoff', 'open-all', 'disabled-changer']) {
  test(`native Lua driver with ${mode} stock confirmation`, async () => {
    const lua = await Lua.create();
    try {
      lua.ctx.source = renderGatedPortalDriver(fixture());
      lua.ctx.tag = tag;
      lua.ctx.mode = mode;
      await lua.doString(String.raw`
        local callbacks, files, nav = {}, {}, {}
        local ids = {'esc_space_restrictor_to_darkscape_1', 'ds_space_restrictor_to_escape'}
        local maps = {'l01_escape', 'k01_darkscape'}
        local step, now, placements, presses, holds, confirms, released = 1, 0, 0, 0, 0, 0, 0
        local shown, contacted, moving = false, false, false
        local function point(x, y, z) return {x=x, y=y, z=z, getH=function() return 0 end} end
        function vector() return {set=function(_, x, y, z) return point(x, y, z) end} end
        function getFS() return {update_path=function(_, _, leaf) return leaf:match('portal%-drive%-(.*)%.txt') end} end
        function time_global() return now end
        function device() return {precache_frame=0} end
        function RegisterScriptCallback(name, fn) callbacks[name] = fn end
        function bind_to_dik(key) assert(key==1); return 17 end
        DIK_keys, key_bindings = {DIK_RETURN=28}, {kFWD=1}
        function io.open(name, op)
          if op == 'rb' and files[name] == nil then return end
          return {read=function() return files[name] end,
            write=function(_, text) files[name] = text; return true end, close=function() return true end}
        end
        local pos = point(-9, 0, 0)
        local function inside(_, p) return math.abs(p.x)<1 and math.abs(p.z)<1 end
        local zone = {name=function() return ids[step] end, id=function() return 889 end, inside=inside,
          spawn_ini=function() return {r_string_ex=function() return 'scripts\\sr_teleport_logic.ltx' end} end}
        local changer = {name=function() return 'changer_'..step end,
          is_level_changer_enabled=function() return mode~='disabled-changer' end}
        db = {storage={{object=zone}, {object=changer}}, actor={
          alive=function() return true end, get_current_holder=function() return nil end,
          position=function() return pos end, set_actor_direction=function() end,
          set_actor_position=function(_, p)
            assert(not inside(zone, p) and p.x <= -3.5, 'placement must be outside the stock volume')
            placements = placements + 1; pos = p
          end}}
        alife_storage_manager = {get_state=function() return {opened_routes=mode=='open-all'} end}
        mlr_utils = {load_var=function() return nil end}
        function ini_file() return {r_string_ex=function(_, id, key)
          assert(id == ids[step]); if key=='enable' then return 'true' end
          if key=='path' then return 'drop_'..step end
        end} end
        function patrol(path)
          assert(path == 'drop_'..step)
          return {point=function(_, index) assert(index==0); return point(mode=='wrong-handoff' and 3 or 2, 0, 0) end}
        end
        game = {top_input_receiver=function() return shown end}
        level = {name=function() return maps[step] end,
          vertex_id=function(p)
            -- A real Marsh gate has no graph cell at its origin.
            if mode=='accepted' and step==2 and p.x==0 and p.z==0 then return -1 end
            nav[#nav+1]=p; return #nav
          end, vertex_position=function(id) return nav[id] end,
          press_action=function(key)
            if key==17 then assert(not shown); presses=presses+1; moving=true; return end
            assert(key==28 and shown and not moving and contacted and mode=='accepted')
            assert(files['approach-'..step] == tag..'\n' and files['enter-'..step] == nil)
            confirms=confirms+1; shown=false
          end,
          hold_action=function(key) assert(key==17 and moving); holds=holds+1; pos=point(pos.x+0.4, pos.y, pos.z) end,
          release_action=function(key) if key==17 then assert(moving); released=released+1; moving=false end end}
        ui_sr_teleport = {msg_box_ui={InitControls=function(self)
          shown=true; self.message_box={IsShown=function() return shown end}
        end}}
        txr_routes = {scan_route=function(id) assert(id==ids[step]); return mode~='closed' and mode~='discovered-only' end}
        xr_effects = {sr_teleport=function(_, obj)
          assert(obj==zone and inside(zone, pos))
          if (txr_routes.scan_route(obj:name()) or mode=='discovered-only') and mode~='missing-dialog' then
            ui_sr_teleport.msg_box_ui.InitControls({name=obj:name()})
          end
        end}
        assert(loadstring(source))()
        on_game_start()
        local function tick(count)
          for _=1,count do
            now=now+140
            callbacks.actor_on_update()
            if not contacted and inside(zone, pos) then
              contacted=true; xr_effects.sr_teleport(db.actor, zone)
            end
          end
        end
        tick(4)
        assert(placements==0 and presses==0)
        files.arm=tag..' 1\n'; tick(25)
        if mode=='open-all' or mode=='disabled-changer' then
          assert(placements==0 and presses==0 and confirms==0 and files['reserved-1']==nil)
          local code=mode=='open-all' and 'open-all-routes-active' or 'named-changer-disabled'
          assert(files.error == tag..' '..code..'\n')
          return
        end
        assert(placements==1 and presses==1 and holds>0 and released==1)
        if mode=='accepted' then
          assert(confirms==1 and files['enter-1']==tag..'\n' and files.error==nil)
          step=2; contacted=false; pos=point(-9, 0, 0)
          tick(10)
          assert(placements==1 and confirms==1 and files['reserved-2']==nil, 'return needs a new arm receipt')
          files.arm=tag..' 2\n'; tick(25)
          assert(placements==2 and presses==2 and confirms==2 and released==2 and files['enter-2']==tag..'\n' and files.error==nil)
        else
          assert(confirms==0 and files['enter-1']==nil)
          local error_code=mode=='wrong-handoff' and 'stock-handoff-prerequisite-failed' or 'stock-confirmation-not-verified'
          assert(files.error == tag..' '..error_code..'\n')
        end
      `);
    } finally {
      lua.global.close();
    }
  });
}
