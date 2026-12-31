import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {Lua} from 'wasmoon-lua5.1';
import {connectSimulation} from '../src/simulation.mjs';

test('host attacks stay scoped to an active player, zone and session',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zm-combat-'));
  const sim=connectSimulation(dir,'l01_escape',{npcCombat:true});
  t.after(()=>{sim.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})});
  const a={level:'l01_escape',id:'alice',x:0,y:0,z:0}, b={...a,id:'bob',x:1};
  const poll=(p,...args)=>sim.defend(p,performance.now(),...args);
  assert.equal(poll({...a,level:'l02_garbage'}),undefined);
  assert.deepEqual(poll(a),[]);
  assert.deepEqual(poll(b),[]);
  const file=join(dir,'targets.txt');
  for(let i=0;i<50 && !existsSync(file);i++) await wait(30);
  const token=readFileSync(file,'utf8').split('\n')[1].split(' ')[0];
  const deliver=seq=>writeFileSync(join(dir,'attacks.txt'),[
    seq+' '+token+' 88 0.12 1 1 0 0',
    (seq+1)+' '+token+' 88 0.12 15 1 0 0',
    (seq+2)+' '+token+' 88 0.12 1 100 0 0',
    'END',''
  ].join('\n'));
  deliver(1);
  for(let i=0;i<30 && !poll(a).length;i++) await wait(30);
  assert.deepEqual(poll(a),[{seq:1,source:88,power:0.12,type:1,direction:[1,0,0]}]);
  assert.deepEqual(poll(b),[]);
  assert.deepEqual(poll(a,false,1),[]);
  await wait(180);
  assert.deepEqual(poll(a),[]);
  sim.leave('alice');
  poll(a);
  deliver(4);
  await wait(180);
  assert.deepEqual(poll(a),[]);
});

test('native hits carry the target revision from capture, even when a newer snapshot arrives before publication', async () => {
  const lua = await Lua.create();
  try {
    lua.ctx.targetsSource = readFileSync(new URL('../dedicated/zonem_targets.script', import.meta.url), 'utf8');
    lua.ctx.hostSource = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    await lua.doString(String.raw`
      local now, callbacks, files = 0, {}, {}
      local key = string.rep('a', 32)
      local function no_op() end
      local function empty() return function() end end
      local pos = {x=0,y=0,z=0,distance_to=function() return 0 end}
      local function vector_at(x,y,z)
          return {x=x,y=y,z=z,distance_to=function() return 0 end}
      end
      function vector() return {set=function(_,x,y,z) return vector_at(x,y,z) end} end
      local actor = {id=function() return 1 end,alive=function() return true end,
          game_vertex_id=function() return 3 end,character_community=function() return 'actor_stalker' end,
          position=function() return pos end}
      local proxy = {id=function() return 2 end,name=function() return 'proxy' end,
          section=function() return 'sim_default_stalker_0' end,alive=function() return true end,
          position=function() return pos end,set_movement_hold=no_op,enable_vision=no_op,
          set_enemy_callback=no_op,take_items_enabled=no_op,set_enable_movement_collision=no_op,
          set_nonscript_usable=no_op,death_sound_enabled=no_op,set_npc_position=no_op}
      local server = {id=2,online=true,name=proxy.name,section_name=proxy.section,
          brain=function() return {can_choose_alife_tasks=no_op} end}
      local registered
      local sim = {object=function(_,id) if registered and id==2 then return server end end,
          register=function() registered=true; callbacks.npc_on_net_spawn(proxy,server) end,
          get_children=empty,set_switch_online=no_op,set_switch_offline=no_op,
          switch_distance=function() return 2000 end}
      function alife() return sim end
      function alife_create() return server end
      db = {actor=actor,storage={}}
      level = {name=function() return 'l01_escape' end,vertex_id=function() return 1 end,
          object_by_id=function(id) if registered and id==2 then return proxy end end}
      ini_sys = {r_float_ex=function() return 2000 end}
      hit = {fire_wound=1,wound=2,strike=3}
      local bandit = {id=function() return 9 end,is_stalker=function() return true end}
      function CAI_Stalker__BeforeHitCallback() return true end
      function RegisterScriptCallback(event, fn) callbacks[event] = fn end
      function time_global() return now end
      function getFS() return {update_path=function(_,_,name) return name end} end
      io.open = function(name, mode)
          if mode=='rb' then
              if not files[name] then return end
              return {read=function() return files[name] end,close=function() return true end}
          end
          return {write=function(_,...) files[name]=table.concat({...}); return true end,close=function() return true end}
      end
      zonem_targets = assert(loadstring(targetsSource .. '\nreturn {start=start}'))()
      assert(loadstring(hostSource))()
      on_game_start()
      files['zonem/worker-level.txt']='l01_escape\n'
      local function publish(revision, timed)
          files['zonem/targets.txt'] = revision .. '\n' .. key .. ' 0 0 0\n' ..
              (timed and 'strike-origin 1\n' or '') .. 'END\n'
          now = now + 100
          callbacks.actor_on_update()
          assert(not files['zonem/worker-error.txt'], files['zonem/worker-error.txt'])
      end
      local function capture()
          local event = {power=0.2,draftsman=bandit,type=hit.fire_wound,direction={x=1,y=0,z=0}}
          assert(CAI_Stalker__BeforeHitCallback(proxy,event,0) == false)
      end
      publish(40)
      local scheduling, enabled = {}, false
      level.zonem_schedule_peer = function(slot, x, y, z)
          if not enabled then return false end
          scheduling[#scheduling+1]={slot,x,y,z}
          return true
      end
      capture()
      publish(41, true)
      local legacy = assert(files['zonem/attacks.txt']:match('^([^\n]+)\nEND\n$'))
      local fields = 0
      for _ in legacy:gmatch('%S+') do fields = fields + 1 end
      assert(fields == 8)
      capture()
      enabled = true
      publish(42, true)
      assert(files['zonem/attacks.txt']:match('\n2 .- 41\nEND\n$'))
      capture()
      assert(#scheduling==2 and scheduling[1][1]==1 and scheduling[1][2]==0)
      assert(scheduling[2][1]==0 and scheduling[2][2]==1)
      publish(42, true)
      assert(#scheduling==2, 'a replay cannot keep a schedule alive')
      publish(43, true)
      assert(files['zonem/attacks.txt']:match(' 41\n3 .- 42\nEND\n$'))
      assert(#scheduling==4)
      files['zonem/targets.txt']='44\nEND\n'
      now=now+100
      callbacks.actor_on_update()
      assert(#scheduling==5 and scheduling[5][1]==0 and scheduling[5][2]==0)
        publish(45, true)
        assert(#scheduling==7)
        now=now+1700
        callbacks.actor_on_update()
        assert(#scheduling==8 and scheduling[8][1]==0 and scheduling[8][2]==0)
        local function at(delta)
          now=now+delta
          callbacks.actor_on_update()
          assert(not files['zonem/worker-error.txt'],files['zonem/worker-error.txt'])
          return assert(files['zonem/population-out.txt'])
        end
        local stale=assert(files['zonem/population-out.txt'])
        assert(at(80)==stale and at(80)==stale)
        local fresh=at(80)
        assert(fresh~=stale)
        files['zonem/targets.txt']='46\n'..key..' 0 0 0\nstrike-origin 1\nEND\n'
        assert(at(80)==fresh)
        local active=at(80)
        assert(active~=fresh)
        files['zonem/targets.txt']='47\nEND\n'
        assert(at(80)==active and at(80)==active and at(80)~=active)
    `);
  } finally {
    lua.global.close();
  }
});

test('native gunfire uses the worker weapon config and firearm damage type', async t=>{
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  const script=readFileSync(new URL('../dedicated/zonem_host.script',import.meta.url),'utf8');
  lua.ctx.host=script+'\nreturn serve';
  await lua.doString(`
    local serve=assert(loadstring(host))()
    local impact, calls=nil,0
    db={actor={id=function() return 1 end, alive=function() return true end}}
    local victim={id=function() return 2 end,name=function() return 'bandit' end,
      section=function() return 'sim_default_bandit_0' end, alive=function() return true end,
      death_time=function() return 0 end,is_stalker=function() return true end,
      get_bone_id=function() return 7 end,hit=function(_,v) impact=v; calls=calls+1 end}
    level={object_by_id=function(id) if id==2 then return victim end end}
    local stock={hit_type='fire_wound',hit_power='0.45, 0.45',hit_impulse='20'}
    ini_sys={section_exist=function(_,s) return s=='wpn_pm' end,
      r_string_ex=function(_,s,k) assert(s=='wpn_pm'); return stock[k] end}
    function vector() return {set=function(_,x,y,z) return {x=x,y=y,z=z} end} end
    hit=setmetatable({wound=2,fire_wound=1},{__call=function() return {} end})
    assert(serve('hit',victim,'wpn_pm',' 0 0 1')=='hit')
    assert(impact.type==hit.fire_wound and impact.impulse==20 and impact.power==0.45)
    assert(impact.draftsman==db.actor and impact.direction.z==1 and impact.bone=='bip01_spine')
    stock.hit_type='wound'
    assert(serve('hit',victim,'wpn_pm',' 0 0 1')=='none')
    stock.hit_type='fire_wound'
    stock.hit_impulse='-20'
    assert(serve('hit',victim,'wpn_pm',' 0 0 1')=='none' and calls==1)
  `);
});
