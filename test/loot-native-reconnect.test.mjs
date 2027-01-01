import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Lua } from 'wasmoon-lua5.1';
import { writeScene } from '../client/bridge.mjs';

const script=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
const receipt='11111111-1111-4111-8111-111111111111';
const scope='2'.repeat(32)+'-33333333-3333-4333-8333-333333333333';

test('a lost loot ACK cannot regrant an item in the existing native game',async()=>{
  const lua=await Lua.create();
  const start=script.indexOf('local scene_key, scene_seq');
  const reset=script.slice(start,script.indexOf('stash_view=(function()',start));
  const receive=script.slice(script.indexOf('local function mark_receipt('),script.indexOf('local function loot_current('));
  const packet=writeScene({seq:1,ack:0,down:false,revives:0,recover:0,rows:[],peers:[],drops:[]},'run',
    new Map(),new Map([[receipt,{id:receipt,scope,section:'bandage',count:1,ammo:0,condition:1}]]));
  try {
    lua.ctx.delivery=packet.split('\n').find(line=>line.startsWith('r '));
    await lua.doString(`
      ${reset}
      local calls=0
      local number=tonumber
      local function read_file() end
      local function printf() end
      local function grant_native(section,count,condition,ammo)
        calls=calls+1
        return section=='bandage'
      end
      ${receive}
      local row={}
      for field in delivery:gmatch('%S+') do row[#row+1]=field end
      local function deliver(count,ack)
        local acks={}
        receive_loot(row,acks)
        assert(calls==count,'grant called '..calls..' times, expected '..count)
        assert(#acks==(ack and 1 or 0))
        if ack then assert(acks[1]=='l '..row[2]) end
      end
      deliver(1,true)
      scene_reset() -- link failed before the bridge read the native ACK
      deliver(1,true)
      row[7]=row[7]:gsub('^2','4')
      deliver(2,true) -- distinct world
      row[3]='sausage'
      scene_reset()
      deliver(2,false) -- changing the payload may not reuse a receipt
      row[2]=row[2]:gsub('^1','5')
      deliver(3,false)
      scene_reset()
      deliver(3,false) -- do not retry an uncertain grant
      row[7]='-'
      row[2]='1'
      row[3]='bandage'
      deliver(4,false)
      deliver(4,false)
      scene_reset()
      deliver(5,false) -- transient IDs still belong to each scene
    `);
  } finally {lua.global.close()}
});
