import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

function fixture(t,count) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world=openWorld(db), run=randomUUID();
  const alpha=world.character('alpha').id, bravo=world.character('bravo').id;
  world.checkpoint([alpha,bravo].map((characterId,i)=>({characterId,pose:{...cordonSpawn(i),id:i?'bravo':'alpha'}})));
  const item={section:'bread',count,condition:1,ammo:0,id:randomUUID()};
  world.confirmLoot(alpha,item);
  const gear=world.liveInventory(alpha,run);
  assert.equal(gear.use(),undefined);
  assert.equal(gear.next()[0].id,item.id);
  assert.equal(gear.use(),undefined);
  world.loot.acknowledge(alpha,[item.id]);
  gear.acknowledge([item.id]);
  assert.deepEqual(gear.track(),['bread']);
  assert.equal(gear.use(),undefined);
  gear.observe({bread:count});
  const spent=()=>db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(item.id)?.units??0;
  return {gear,alpha,bravo,run,db,spent};
}

test('native use spends once through lost responses, late samples and a reopened world', t=>{
  const {gear,db,alpha,bravo,run,spent}=fixture(t,2);
  const offer=gear.use().offers.bread;
  assert.match(offer,/^[0-9a-f]{32}$/);
  assert.equal(gear.use().offers.bread,offer);
  assert.equal(gear.use(offer,{bread:2}).approved,true);
  assert.equal(spent(),1);
  gear.observe({bread:2});
  assert.equal(gear.use(),undefined);
  assert.equal(gear.use(offer,{bread:2}).approved,true);
  const world=openWorld(db);
  const again=world.liveInventory(alpha,run);
  assert.deepEqual(again.next(),[]);
  again.track();
  again.observe({bread:2});
  assert.equal(again.use(offer,{bread:2}).approved,true);
  assert.equal(world.liveInventory(bravo,run).use(offer,{bread:2}).approved,false);
  assert.equal(world.liveInventory(alpha,randomUUID()).use(offer,{bread:2}).approved,false);
  again.observe({bread:2});
  again.observe({bread:1});
  assert.equal(spent(),1);
  const next=again.use().offers.bread;
  assert.notEqual(next,offer);
  assert.equal(again.use(next,{bread:1}).approved,true);
  assert.equal(spent(),2);
  assert.equal(again.use(),undefined);
  assert.deepEqual(world.liveInventory(alpha,randomUUID()).next(),[]);
});

test('invalid, stale, mismatched or downed requests cannot burn a second unit',t=>{
  const {gear,spent}=fixture(t,2);
  assert.equal(gear.use({}),undefined);
  assert.equal(gear.use('0'.repeat(32),{bread:2}).approved,false);
  assert.equal(gear.use(gear.use().offers.bread,{bread:2},false).approved,false);
  assert.equal(gear.use(gear.use().offers.bread,{}).approved,false);
  assert.equal(spent(),0);
  const stale=gear.use().offers.bread;
  gear.observe({bread:1});
  assert.equal(gear.use(stale,{bread:1}).approved,false);
  assert.equal(spent(),1);
});

test('stock veto and deferred native use preserve original checks, item identity and a single callback',async()=>{
  const lua=await Lua.create();
  try {
    const source=readFileSync(new URL('../client/gamedata/scripts/zonem.script',import.meta.url),'utf8');
    const food=source.slice(source.indexOf('local native_food ='),source.indexOf('local scene_interval ='));
    await lua.doString(String.raw`
local scene_key,downed,allow,online,eaten=true,false,false,true,0
local now=1
function time_global() return now end
local function read_file() return online and 'online' end
local actor={alive=function() return true end,id=function() return 1 end,
    eat=function(self,item) eaten=eaten+1 end}
db={actor=actor}
local label='bread0002'
local item={id=function() return 2 end,section=function() return 'bread' end,
    name=function() return label end,parent=function() return actor end,
    get_remaining_uses=function() return 1 end}
level={name=function() return 'l01_escape' end,object_by_id=function() return item end}
function alife() return {object=function() return {parent_id=1,section_name=item.section,name=item.name} end} end
_G.CInventory__eat=function() return allow end
${food}
local function token(n) return string.rep(n,32) end
local function offer(n) native_food.step('\nu bread '..token(n)..'\n',now) end
local function reply(n,approved) native_food.step('\nU '..token(n)..' '..approved..'\n',now) end
local function check(n)
    local lines={}
    native_food.append(lines,{items={bread=1}})
    assert(n and lines[1]=='u '..token(n) and lines[2]=='q bread 1' or not n and #lines==0)
end
offer('a')
assert(not _G.CInventory__eat(item))
check()
allow=true
assert(_G.CInventory__eat({section=function() return 'other' end}))
online=false
assert(not _G.CInventory__eat(item))
check()
online=true
assert(not _G.CInventory__eat(item))
assert(not _G.CInventory__eat(item))
check('a')
reply('f',1)
check('a')
reply('a',0)
check()
offer('b')
assert(not _G.CInventory__eat(item))
label='bread0003'
reply('b',1)
assert(eaten==0)
offer('c')
assert(not _G.CInventory__eat(item))
reply('c',1)
reply('c',1)
assert(eaten==1)
check()
`);
  } finally { lua.global.close(); }
});

test('different single-use foods have separate approvals and stock debits through a mixed inventory sample',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world=openWorld(db),character=world.character('alpha').id;
  world.checkpoint([{characterId:character,pose:{...cordonSpawn(0),id:'alpha'}}]);
  const items=['bread','sausage','mre'].map(section=>({section,count:2,condition:1,ammo:0,id:randomUUID()}));
  for(const item of items)world.confirmLoot(character,item);
  const gear=world.liveInventory(character,randomUUID());
  const receipts=gear.next().map(row=>row.id);
  world.loot.acknowledge(character,receipts);
  gear.acknowledge(receipts);
  gear.track();
  const stock={bread:2,sausage:2,mre:2};
  gear.observe(stock);
  const {offers}=gear.use();
  assert.deepEqual(Object.keys(offers).sort(),['bread','sausage']);
  assert.notEqual(offers.bread,offers.sausage);
  assert.equal(gear.use(offers.sausage,stock).approved,true);
  gear.observe(stock);
  assert.deepEqual(gear.use().offers,{bread:offers.bread});
  assert.equal(gear.use(offers.bread,stock).approved,true);
  gear.observe({...stock,bread:1});
  assert.deepEqual(Object.keys(gear.use().offers),['bread']);
  gear.observe({...stock,bread:1,sausage:1});
  assert.equal(gear.use(offers.sausage,stock).approved,true);
  assert.deepEqual(items.map(item=>world.inventory.depletion.remaining(item)[0].count),[1,1,2]);
});

test('only stock reviewed foods get approval tokens even across inventory sampling pages',async t=>{
  const {singleUseFood}=await import('../src/food.mjs');
  const {foodSections}=await import('../harness/food-sections.mjs');
  assert.deepEqual(singleUseFood,foodSections);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world=openWorld(db),character=world.character('alpha').id;
  world.checkpoint([{characterId:character,pose:{...cordonSpawn(0),id:'alpha'}}]);
  const all=[...singleUseFood,'chocolate','kolbasa','mre'];
  for(const section of all)world.confirmLoot(character,{id:randomUUID(),section,count:1,condition:1,ammo:0});
  const gear=world.liveInventory(character,randomUUID());
  for(let i=0;i<5;i++) {
    const ids=gear.next().map(row=>row.id);
    if(!ids.length)break;
    world.loot.acknowledge(character,ids);
    gear.acknowledge(ids);
  }
  for(let i=0;i<3;i++)gear.observe(Object.fromEntries(gear.track().map(name=>[name,1])));
  const {offers}=gear.use();
  assert.deepEqual(Object.keys(offers).sort(),[...foodSections].sort());
  assert.equal(new Set(Object.values(offers)).size,foodSections.length);
  assert.equal(gear.use(offers.nuts,{bread:1}).approved,false);
  assert.equal(gear.use(offers.beans,{beans:1}).approved,true);
  assert.deepEqual(db.prepare('SELECT section FROM inventory_items JOIN inventory_consumption ON id=item_id')
    .all().map(r=>r.section),['beans']);
});
