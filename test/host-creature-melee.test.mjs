import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { createPopulation } from '../src/population.mjs';

const script = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
const level = 'l01_escape';
const pose = { level, x: 0, y: 0, z: 0 };
const families = ['zombie', 'snork', 'tushkano', 'pseudodog'];

async function hostFrames(actions) {
  const lua = await Lua.create();
  const frames = new Map();
  try {
    lua.ctx.capture = (label, text) => frames.set(label, text);
    await lua.doString(script + String.raw`
      local callbacks, files={}, {['zonem/worker-level.txt']='l01_escape\n'}
      local current_map, now = 'l01_escape', 0
      local objects, storage = {}, {}
      local function object(id, section, monster)
        local wrapper = {alive=function(self) return self.health>0 end, health=1,
          id=function() return id end, section=function() return section end,
          name=function() return section..id end, is_monster=function() return monster end,
          is_stalker=function() return not monster end,
          get_visual_name=function() return [[monsters\]]..section:match('^[a-z]+')..[[\fixture]] end,
          get_enemy=function(self) return self.enemy end,
          get_monster_state=function(self) return self.state end,
          direction=function() return {getH=function() return 0 end} end,
          position=function() return {x=id,y=0,z=2} end}
        objects[id]=wrapper
        if monster then storage[id]=true end
        return wrapper
      end
      local actor=object(1,'actor',false)
      local stalker=object(6,'sim_default_stalker_0',false)
      local zombie=object(10,'zombie_weak',true)
      local snork=object(11,'snork_normal',true)
      local tushkano=object(12,'tushkano_normal',true)
      local pseudodog=object(13,'pseudodog_normal',true)
      local dog=object(14,'dog_normal',true)
      local proxy=object(15,'sim_default_stalker_0',false)
      db={actor=actor,storage=storage}
      level={name=function() return current_map end,object_by_id=function(id) return objects[id] end}
      local sim={switch_distance=function() return 2000 end,object=function() end}
      function alife() return sim end
      function time_global() return now end
      function RegisterScriptCallback(event,fn) callbacks[event]=fn end
      function getFS() return {update_path=function(_,_,name) return name end} end
      ini_sys={r_float_ex=function() return 2000 end}
      hit={wound=1,strike=2,fire_wound=3}
      monster_state={eStateAttack_Melee=34,eStateAttack_RunAttack=35,eStateAttack_Attack_On_Run=57}
      io.open=function(name,mode)
        if mode=='rb' then
          if not files[name] then return end
          return {read=function() return files[name] end,close=function() end}
        end
        return {write=function(_,...) files[name]=table.concat({...});return true end,close=function() return true end}
      end
      local function sample(label)
        assert(worker_step(now))
        capture(label,files['zonem/population-out.txt'])
      end
      local function contact(event_name,victim,attacker,field,value)
        local event={draftsman=attacker,weapon_id=attacker:id(),type=hit.wound,power=0.1}
        if field then event[field]=value end
        local flags={ret_value=false}
        local callback=assert(callbacks[event_name])
        if event_name=='actor_on_before_hit' then callback(event,0,flags)
        else callback(victim,event,0,flags) end
        assert(flags.ret_value==false and event.draftsman==attacker)
        assert(event.power==(field=='power' and value or 0.1))
      end
    ` + actions);
  } finally {
    lua.global.close();
  }
  const population = createPopulation(level);
  const rows = new Map();
  let at = 0;
  for (const [label, text] of frames) {
    assert.equal(population.ingest(text, ++at), true, text);
    rows.set(label, Object.fromEntries(population.view(pose, at).map((row) => [row.section.split('_')[0], row])));
  }
  return rows;
}

test('typed stock melee contacts increment only the live attacker serial for all four families', async () => {
  const frames = await hostFrames(String.raw`
    zombie.state=33 -- pursuit, no melee substate or impact
    sample('baseline')
    zombie.enemy=stalker
    snork.enemy=zombie
    tushkano.enemy=actor
    pseudodog.enemy=stalker
    snork.state=monster_state.eStateAttack_RunAttack
    now=105
    contact('npc_on_before_hit',stalker,zombie)
    contact('monster_on_before_hit',zombie,snork)
    contact('actor_on_before_hit',actor,tushkano)
    contact('npc_on_before_hit',stalker,pseudodog)
    -- Same event path within the existing visual debounce interval.
    now=123
    contact('npc_on_before_hit',stalker,zombie)
    now=200
    sample('contacts')
    now=350
    contact('npc_on_before_hit',stalker,zombie)
    contact('monster_on_before_hit',zombie,snork)
    now=400
    sample('later')
  `);
  for (const family of families) {
    const before = frames.get('baseline')[family];
    const row = frames.get('contacts')[family];
    assert.equal(before.attack, undefined);
    assert.equal(row.id, before.id);
    assert.equal(row.attack, 1);
    assert.equal(row.hp, 1);
    assert.equal(row.impact, undefined);
    assert.equal(frames.get('later')[family].attack, family === 'zombie' ? 2 : 1);
  }
});

test('non-melee, wrong-enemy, expired-zone and proxy events cannot publish a creature attack', async () => {
  const frames = await hostFrames(String.raw`
    sample('baseline')
    zombie.enemy=stalker
    dog.enemy=stalker
    now=100
    contact('npc_on_before_hit',stalker,zombie,'type',hit.fire_wound)
    contact('npc_on_before_hit',stalker,zombie,'weapon_id',stalker:id())
    contact('npc_on_before_hit',stalker,zombie,'power',0)
    contact('npc_on_before_hit',stalker,dog)
    contact('monster_on_before_hit',tushkano,zombie)
    targets={owns=function(id) return id==proxy:id() end}
    zombie.enemy=proxy
    contact('npc_on_before_hit',proxy,zombie)
    zombie.enemy=stalker
    zombie.health=0
    contact('npc_on_before_hit',stalker,zombie)
    zombie.health=1
    current_map='l02_garbage'
    contact('npc_on_before_hit',stalker,zombie)
    current_map='l01_escape'
    now=200
    sample('invalid')
  `);
  for (const row of Object.values(frames.get('invalid'))) assert.equal(row.attack, undefined);
});
