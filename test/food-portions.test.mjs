import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openFoodPortions } from '../src/food-portions.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { stockRoots } from '../harness/food-sections.mjs';
import { foodPortionRegistry } from '../harness/food-portions-registry.mjs';
import { verifyPortionFood } from '../harness/food-portions-stock.mjs';
import { parseFoodPortionReply } from '../harness/food-portions-live.mjs';

const object = (uses,nativeId=21) => ({count:1,uses,nativeId,nativeName:'mre_'+nativeId});

test('native failures preserve the reason only for a complete matching challenge', () => {
  const nonce = '1'.repeat(32);
  const reply = 'FOOD_PORTION_1 ' + nonce + '\nDENIED spawn_result\nEND\n';
  assert.throws(() => parseFoodPortionReply(reply,nonce),{nativeReason:'spawn_result'});
  assert.equal(parseFoodPortionReply(reply,'2'.repeat(32)),undefined);
  assert.equal(parseFoodPortionReply(reply.slice(0,-1),nonce),undefined);
});

test('the stock audit pins MRE portions, ordinary food effects and the split hook', {
  skip: !existsSync(join(stockRoots.configs,'defines.ltx')) && 'private stock extraction unavailable',
}, async () => {
  assert.deepEqual(await verifyPortionFood(),{
    section:'mre',maxUses:3,binding:'bind_item.bind',stockSplit:'bind_item.func_separate',
  });
});

test('authenticated dispatcher scopes each debit, accepts one matching callback readback and preserves cold quantities', t => {
  const directory = mkdtempSync(join(tmpdir(),'zonem-mre-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const path = join(directory,'world.sqlite');
  const db = new DatabaseSync(path);
  const world = openWorld(db), scope = new Map();
  const alpha = world.character('alpha').id, bravo = world.character('bravo').id;
  world.checkpoint([alpha,bravo].map((characterId,index)=>({
    characterId,pose:{id:index ? 'bravo' : 'alpha',...cordonSpawn(index)},
  })));
  const portions = openFoodPortions(db), lot = randomUUID();
  const grant = {section:'mre',count:1,uses:3};
  assert.throws(() => portions.grant(alpha,lot,{...grant,section:'mint'}),{code:'INVALID_FOOD_GRANT'});
  assert.throws(() => portions.grant(alpha,lot,{...grant,uses:4}),{code:'INVALID_FOOD_GRANT'});
  assert.equal(portions.grant(alpha,lot,grant).uses,3);
  assert.throws(() => portions.grant(bravo,lot,grant),{code:'FOOD_GRANT_CONFLICT'});
  assert.throws(() => portions.grant(alpha,randomUUID(),grant),{code:'FOOD_LOT_EXISTS'});
  db.close();

  let store;
  function open(run) {
    scope.set('alpha',{run,active:true});
    scope.set('bravo',{run,active:true});
    store = openStore(path,['portions'],true,foodPortionRegistry(id=>scope.get(id)));
    for (const [playerId,characterId] of [['alpha',alpha],['bravo',bravo]]) {
      store.notify('player.join',{worldId:world.worldId,playerId,characterId});
    }
  }
  const send = (action,args={},player='alpha') =>
    store.execute(player,{request:randomUUID(),action:'portions.'+action,args});
  const run = randomUUID();
  try {
    open(run);
    assert.deepEqual(send('state',{characterId:alpha},'bravo'),{data:null});
    assert.deepEqual(send('offer',{sample:object(3)}),{data:null});
    assert.equal(send('bind',{sample:{...object(3),count:2}}).code,'FOOD_BIND_MISMATCH');
    assert.deepEqual(send('bind',{sample:object(3)}).data,{id:lot,section:'mre',uses:3,bound:true});
    assert.equal(send('bind',{sample:object(3,24)}).code,'FOOD_BIND_MISMATCH');

    const offer = send('offer',{sample:object(3)}).data;
    assert.equal(offer.before,3);
    assert.equal(send('approve',{token:offer.token,sample:object(3),characterId:alpha},'bravo').code,'FOOD_APPROVAL_DENIED');
    assert.equal(send('approve',{token:offer.token,sample:object(3,24)}).code,'FOOD_APPROVAL_DENIED');
    assert.equal(send('state').data.uses,3);
    const approve = send('approve',{token:offer.token,sample:object(3)}).data;
    assert.deepEqual([approve.before,approve.after,approve.replayed],[3,2,false]);
    assert.equal(send('offer',{sample:object(2)}).data,null);
    store.close();
    store = undefined;

    open(run);
    assert.deepEqual(send('approve',{token:offer.token,sample:object(3)}).data,{...approve,replayed:true});
    const evidence = { ...object(2),before:3,callbacks:1 };
    assert.equal(send('confirm',{token:offer.token,evidence:{...evidence,callbacks:2}}).code,'FOOD_EVIDENCE_MISMATCH');
    assert.equal(send('confirm',{token:offer.token,evidence:{...evidence,uses:1}}).code,'FOOD_EVIDENCE_MISMATCH');
    assert.equal(send('confirm',{token:offer.token,evidence}).data.confirmed,true);
    assert.equal(send('confirm',{token:offer.token,evidence}).data.replayed,true);
    assert.equal(send('state').data.uses,2);
    store.notify('player.leave',{worldId:world.worldId,playerId:'alpha',characterId:alpha});
    assert.equal(send('state').code,'FOOD_SESSION_INACTIVE');
    store.close();
    store = undefined;

    open(randomUUID());
    assert.deepEqual(send('state').data,{id:lot,section:'mre',uses:2,bound:false});
    assert.equal(send('approve',{token:offer.token,sample:object(2)}).code,'FOOD_APPROVAL_DENIED');
    const cold = object(2,32);
    assert.equal(send('bind',{sample:cold}).data.bound,true);
    assert.equal(send('offer',{sample:{...cold,count:2}}).data,null);
    for (const before of [2,1]) {
      const sample = object(before,32);
      const {token} = send('offer',{sample}).data;
      assert.equal(send('approve',{token,sample}).data.after,before-1);
      const terminal = before === 1 ? { count:0,onlineAbsent:true,alifeAbsent:true } : {};
      const next = {...sample,uses:before-1,before,callbacks:1,...terminal};
      if (before === 1)
        assert.equal(send('confirm',{token,evidence:{...next,alifeAbsent:false}}).code,'FOOD_EVIDENCE_MISMATCH');
      assert.equal(send('confirm',{token,evidence:next}).data.confirmed,true);
    }
    assert.equal(send('state').data.uses,0);
    assert.equal(send('offer',{sample:{count:0,uses:0}}).data,null);
  } finally {
    store?.close();
  }
});

test('the native sidecar defers stock Eat until approval and checks the exact partial and depleted objects', async () => {
  const lua = await Lua.create();
  try {
    const probe = readFileSync(new URL('../harness/food-portions-native.script',import.meta.url),'utf8');
    lua.ctx.probe = probe;
    await lua.doString(probe);
    await lua.doString(String.raw`
local files,hooks={},{}
local input,output="zonem/food-portions.in","zonem/food-portions.out"
local key="52b41f76-af99-4ebe-96a4-ab0d53052b93"
local clock,uses,calls,held=1,3,0,false
local map,precache,spawns="fake_start",0,0
local array_return=false
local item,server,online
local actor={id=function() return 0 end,alive=function() return true end}
item={id=function() return 21 end,name=function() return "mre_21" end,
    section=function() return "mre" end,parent=function() return actor end,get_max_uses=function() return 3 end,
    get_remaining_uses=function() return uses end}
actor.iterate_inventory=function(_,fn) if held then fn(nil,item) end end
actor.eat=function(_,object)
    assert(object==item)
    calls,uses=calls+1,uses-1
    hooks.actor_on_item_use(item)
end
db={actor=actor}
alife=function() return {object=function(_,id) if id==21 then return server end end} end
level={name=function() return map end,object_by_id=function(id) if id==21 then return online end end}
device=function() return {precache_frame=precache} end
_G.CInventory__eat=function() return true end
time_global=function() return clock end
RegisterScriptCallback=function(name,fn) hooks[name]=fn end
getFS=function() return {update_path=function(_,_,path) return path end} end
system_ini=function()
    local strings={class="II_FOOD",kind="i_food",script_binding="bind_item.bind"}
    return {r_string=function(_,_,k) return strings[k] end,r_u32=function() return 3 end,
        r_bool=function(_,_,k) return k~="quest_item" end,line_exist=function() return false end}
end
alife_create_item=function(section,parent,options)
    assert(section=="mre" and parent==actor and options.uses==2)
    spawns=spawns+1
    server={id=21,parent_id=0,name=item.name,section_name=item.section}
    if array_return then return {server} end
    return server -- ItemProcessor's non-ammo path returns the native entity itself.
end
printf=function(...) error(string.format(...)) end
io.open=function(path,mode)
    if mode=="rb" and not files[path] then return end
    return {read=function() return files[path] end,close=function() return true end,
        write=function(_,... ) files[path]=table.concat({...});return true end}
end
local function send(i,body)
    files[output]=nil
    files[input]="FOOD_PORTION_1 "..string.format("%032x",i).." "..body.."\nEND\n"
    hooks.actor_on_update()
    return files[output]
end

on_game_start()
files["zonem/test.flag"]=""
files["zonem/replica.txt"]="client"
files["zonem/link.txt"]="online"
files["zonem/scene.txt"]=key.." 0 0 0 0\nEND\n"
assert(not send(1,"sample") and spawns==0)
map,precache="l01_escape",1
hooks.actor_on_net_destroy()
hooks.on_game_load()
hooks.actor_on_update()
assert(not files[output] and spawns==0)
precache=0
hooks.actor_on_update()
assert(files[output]:find("SAMPLE 0 0 - -",1,true))
assert(loadstring(probe))()
on_game_start()
assert(send(2,"project 2 "..string.format("%032x",1)):find("DENIED projection_unarmed",1,true) and spawns==0)
assert(send(3,"sample"):find("SAMPLE 0 0 - -",1,true))
hooks.on_game_load()
assert(send(30,"project 2 "..string.format("%032x",3)):find("DENIED projection_unarmed",1,true) and spawns==0)
assert(send(31,"sample"):find("SAMPLE 0 0 - -",1,true))
assert(not send(4,"project 2 "..string.format("%032x",31)) and spawns==1)
held,online=true,item
hooks.actor_on_update()
assert(not files[output]) -- The default three uses are still being initialized.
uses=2
hooks.actor_on_update()
assert(files[output]:find("SAMPLE 1 2 21 mre_21",1,true))

local token=string.rep("a",32)
assert(send(5,"gate "..token.." 21 mre_21 2"):find("GATED",1,true) and calls==0)
assert(send(6,"eat "..string.rep("b",32).." 21 mre_21 2"):find("DENIED stock_gate",1,true) and calls==0)
assert(not send(7,"eat "..token.." 21 mre_21 2"))
assert(calls==1 and uses==1 and held)
clock=clock+1
hooks.actor_on_update()
assert(files[output]:find("USED "..token.." 21 mre_21 2 1 1",1,true))
token=string.rep("b",32)
assert(not send(8,"gate "..token.." 21 mre_21 1")) -- Native food effect has not finished.
clock=clock+10001
hooks.actor_on_update()
assert(files[output]:find("GATED",1,true))
assert(not send(9,"eat "..token.." 21 mre_21 1"))
assert(calls==2 and uses==0)
clock=clock+1
held,online=false,nil
hooks.actor_on_update()
assert(not files[output]) -- The ALife entity has not been removed.
server=nil
hooks.actor_on_update()
assert(files[output]:find("USED "..token.." 21 mre_21 1 0 1",1,true))
assert(send(10,"sample"):find("SAMPLE 0 0 - -",1,true))
assert(send(11,"project 2 "..string.format("%032x",10)):find("DENIED projection_already_attempted",1,true))
assert(spawns==1)

assert(loadstring(probe))()
on_game_start()
array_return=true
assert(send(12,"sample"):find("SAMPLE 0 0 - -",1,true))
assert(send(13,"project 2 "..string.format("%032x",12)):find("DENIED spawn_result",1,true))
assert(send(14,"project 2 "..string.format("%032x",12)):find("DENIED projection_already_attempted",1,true))
assert(spawns==2)
`);
  } finally {
    lua.global.close();
  }
});
