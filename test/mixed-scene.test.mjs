import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';
import { writeScene } from '../client/bridge.mjs';

const src = readFileSync(new URL('../client/gamedata/scripts/zonem.script', import.meta.url), 'utf8');
const reader = src.slice(src.indexOf('local native_food ='), src.indexOf('    local inv,err=native_inventory()',src.indexOf('local function native_step(')));
const rows = [{ id:'wolf', x:1,y:0,z:0,yaw:0,hp:0,kind:'m',model:'monsters/dog',section:'dog_weak' }];
const frame = {
  rows, peers:[{ id:'bravo',hp:0,shots:2,weapon:'wpn_pm',outfit:'novice_outfit' }],
  drops:[{ id:'rounds',source:'alpha',x:0,y:0,z:1,count:4 }],
  strikes:[{ seq:1,source:121,type:2,power:0.25,direction:[0,0,1] }],
  body:{ target:'wolf',revision:2,rows:[{ token:'fur',section:'mutant_part_dog_tail',count:1,condition:1,ammo:0 }] }
};
for (const food of [false,true]) test('bridge to Lua processes wounded peer, hits, NPCs and loot with food offers ' + food, async () => {
  const lua = await Lua.create();
  try {
    const use = food ? { offers:{bread:'f'.repeat(32)} } : undefined;
    lua.ctx.packet = writeScene({...frame,use}, 'a123', new Map(),new Map());
    lua.ctx.food = food;
    lua.ctx.reader = reader;
    assert.ok(reader.includes('native_food.step(data,now)'));
    await lua.doString(String.raw`
      local step=assert(loadstring(reader..'\nend\nreturn native_step'))()
      local seen={}
      refreshed,revives,scene_actions,number=true,0,{},tonumber
      function supported_level() return true end
      function read_file(name)
        if name=='link.txt' then return 'online' end
        if name=='scene.txt' then return packet end
      end
      local original=function() return true end
      CInventory__eat=original
      db={actor={position=function() return {x=0,y=0,z=0} end}}
      stash_view={update=function() end}
      function drops_start() end
      function sync_stock() return true end
      function shot_sound_positions() return {} end
      function hostile_hit(t) seen.hit=t[3]=='121' end
      function replica_probe() end
      zonem_render={
        wounded=function(id,down) seen.wound=id=='bravo' and down end,
        equip=function(id,weapon) seen.weapon=id=='bravo' and weapon=='wpn_pm' end,
        outfit=function(id,section) seen.outfit=id=='bravo' and section=='novice_outfit' end,
        accept_population=function(r) seen.npc=#r==1 and r[1].id=='wolf' end,
      }
      function update_loot(b,body,list)
        seen.loot=body and body.kind=='mutant' and body.id=='wolf' and #list==1 and list[1].token=='fur'
      end
      function drops_update(d) seen.drop=#d==1 and d[1].count==4 end
      step('l01_escape',1000)
      for _,key in ipairs({'hit','wound','weapon','outfit','npc','loot','drop'}) do assert(seen[key],key) end
      assert((CInventory__eat~=original)==food)
    `);
  } finally { lua.global.close(); }
});
