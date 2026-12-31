import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';
import { createScene } from '../src/scene.mjs';

const source=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');

test('local breath guard preserves injury, low stamina, bleeding and mask audio', async () => {
  const lua=await Lua.create();
  try {
    lua.ctx.install=source.slice(source.indexOf('local function guard_breathing()'),
      source.indexOf('-- The native level changer'))+'\nguard_breathing()';
    await lua.doString(String.raw`
      local managed=false
      function replica_mode() return managed end
      local actor={health=0.98,power=1,bleeding=0}
      db={actor=actor}
      function ini_file(name)
        assert(name==[[plugins\actor_effects.ltx]])
        return {r_float_ex=function(_,section,key)
          if section=='settings_health' and key=='level2' then return 0.3 end
          if section=='settings_speed' and key=='stamina' then return 0.4 end
        end}
      end
      local function native() return 'native' end
      actor_effects={play_sound_breath=native,play_sound_breath_mask=native}
      assert(loadstring(install))()
      assert(actor_effects.play_sound_breath==native)
      managed=true
      assert(loadstring(install))()
      local play=actor_effects.play_sound_breath
      assert(not play(actor) and play({})=='native')
      actor.power=0.39;assert(play(actor)=='native')
      actor.power=0.8;actor.health=0.3;assert(play(actor)=='native')
      actor.health=1;actor.bleeding=0.01;assert(play(actor)=='native')
      actor.bleeding=0;assert(not play(actor))
      assert(actor_effects.play_sound_breath_mask==native)
    `);
  } finally { lua.global.close(); }
});

test('nearby HUD still identifies downed players without displaying a health number',async()=>{
  const lua=await Lua.create();
  try {
    lua.ctx.hud=source.slice(source.indexOf('local function show_nearest'),source.indexOf('local crowd, next_probe'))+'\nreturn show_nearest';
    await lua.doString(String.raw`
      local hint
      local ui={GetCustomStatic=function() return {wnd=function() return {TextControl=function()
        return {SetText=function(_,text) hint=text end}
      end} end} end,AddCustomStatic=function() end}
      function stock_notice() end
      function get_hud() return ui end
      function read_file() return 'online' end
      function closest() return {label='Mossy',id='friend',flags=0},3 end
      aid={target=function()end}
      peers={{}};ally_hp={friend=0.33};hud_active=true;refreshed=1
      local show=assert(loadstring(hud))()
      show({},1000)
      assert(hint and hint:find('Mossy') and not hint:find('33') and not hint:find('HP'))
      ally_hp.friend=0;show({},2100)
      assert(hint:find('Mossy') and hint:find('Down'))
    `);
  } finally { lua.global.close(); }
});

test('attachment bits follow the held weapon and never leak to the next weapon',()=>{
  const scene=createScene();
  const a={id:'a',level:'l01_escape',x:0,y:0,z:0}, b={...a,id:'b'};
  const message=(addons,weapon='wpn_ak74')=>({inventory:{weapon,addons,hp:0.33,loaded:5,reserve:0},actions:[]});
  for(const [mask,weapon,expected] of [[2,undefined,2],[7,undefined,7],[8],[-1],[0],[null],[3,'-'],[undefined,'wpn_pm']]){
    scene.update(a,message(mask,weapon),1);
    const peer=scene.update(b,message(),2).peers[0];
    assert.equal(peer.addons,expected);
    assert.equal(peer.hp,0.33);
  }
});
