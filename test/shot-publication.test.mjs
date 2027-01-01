import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Lua} from 'wasmoon-lua5.1';

const source=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
function part(start,stop) {
  const i=source.indexOf(start), j=source.indexOf(stop,i);
  assert(i>=0 && j>i);
  return source.slice(i,j);
}

test('real fire callback wakes the next actor frame, batches rapid shots and resets on travel',async()=>{
  const lua=await Lua.create();
  try {
    lua.ctx.fixture = [
      part('local scene_key, scene_seq','stash_view=(function()'),
      part('local function scene_action(','local loot_ui,'),
      part('local scene_interval =',"    local data=read_file('scene.txt',65536)"),
      '    return scene_actions\nend',
      'local fire\nlocal function register_weapon(fn) fire=fn end',
      part('pcall(register_weapon,function(id,count)','            restrict_saves()'),
      'scene_key="a"\nreturn native_step,fire,scene_reset',
    ].join('\n');
    await lua.doString(String.raw`
      refreshed=true
      function supported_level(level) return level=='l01_escape' end
      function read_file() return 'online' end
      function device() return {cam_pos={x=2,y=2,z=2},cam_dir={x=1,y=0,z=0}} end
      local step,fire,reset=assert(loadstring(fixture))()
      local function sample(t) return step('l01_escape',t) end
      assert(#sample(0)==0)
      assert(not sample(164))
      assert(#sample(165)==0)
      fire('wpn_pm',7)
      local one=sample(166)
      assert(#one==1 and one[1].action=='shot' and one[1].coords:find(' 1.000000',1,true))
      assert(not sample(167))
      fire('wpn_pm',6)
      fire('wpn_pm',5)
      assert(not sample(265))
      assert(#sample(266)==3)
      assert(not sample(366)) -- unacknowledged shots cannot schedule themselves
      assert(#sample(431)==3)
      fire('wpn_pm',4)
      assert(#sample(432)==4)
      fire('wpn_pm',3)
      assert(not sample(433))
      assert(#sample(2)==5) -- timer reset
      fire('wpn_pm',2) -- queue full
      assert(not sample(102))
      reset()
      assert(#sample(110)==0 and not sample(211))
    `);
    assert.match(source,/if rendering and scene_last and scene_due\(now\) and db and db\.actor then\s+native_update\(level\.name\(\),now\)/);
  } finally { lua.global.close(); }
});
