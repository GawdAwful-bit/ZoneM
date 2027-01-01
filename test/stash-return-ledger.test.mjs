import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Lua} from 'wasmoon-lua5.1';
import {openStashWorld} from '../harness/stash-world.mjs';
import {parseReturnLedgerInventory} from '../harness/stash-return-ledger-native.mjs';
import {openStashReturnLedger,proveStashReturnGear} from '../harness/stash-return-ledger.mjs';
import {openInventory} from '../src/inventory.mjs';
import {openWorld} from '../src/persistence.mjs';
import {cordonSpawn} from '../src/world.mjs';

const origin='1'.repeat(29), coldBoot='2'.repeat(29), boot='3'.repeat(29);
const lease='a'.repeat(32), nonce='b'.repeat(32);
const operation='11111111-1111-4111-8111-111111111111', stash='22222222-2222-4222-8222-222222222222';
const cold={status:'verified',actor:0,box:127,id:128,name:'itm_backpack128',section:'itm_backpack',before:0,after:1,origin};
const scope={operation,boot,lease,nonce,cold};
const observed={...cold,status:'observed',operation,boot,count:1,ammo:0,condition:0.83,alifeCondition:0.83};
const stem=tag=>`zonem_l01_escape_${tag.repeat(32)}`;
const level='l01_escape';

async function fixture(t) {
  const root=mkdtempSync(join(process.cwd(),'.stash-return-ledger-'));
  const dbPath=join(root,'world.sqlite');
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const db=new DatabaseSync(dbPath);
  let evidence;
  try {
    const world=openWorld(db), player='native-placement', characterId=world.character(player).id, pose={...cordonSpawn(0),id:player};
    const session={active:true,characterId,pose};
    world.checkpoint([session]);
    const inventory=openInventory(db,{isStockSection:()=>true}), backpackId=randomUUID();
    inventory.grant(characterId,backpackId,{section:'itm_backpack',count:1,ammo:0,condition:1});
    let counter=0;
    const position={level,x:pose.x,y:pose.y,z:pose.z};
    const native={
      async send(op){return op==='probe' ? {status:'anchor',position} : {status:'ready',nativeId:cold.box,position,items:[]};},
      async snapshot(){return {stem:stem(String(++counter))};},
    };
    const stashes=openStashWorld(db,{enabled:true,worldId:world.worldId,liveSession:()=>session,placement:()=>position,
      reachable:()=>true,canSpend:()=>true,workerFor:()=>native});
    const request='stock-placed';
    const placed=await stashes.place({}, {request,backpackId,revision:0});
    evidence={operation,cold,coldBoot,coldStem:stem('e'),proof:{container:placed.container,nativeId:cold.box,position,
      request,backpackId,placementStem:placed.checkpoint}};
  } finally {db.close();}
  return {dbPath,evidence};
}

test('condition evidence must identify the exact equipped stock object on a distinct boot',()=>{
  const header=`RETURNLEDGER1 ${boot} ${lease} ${nonce} ${operation} ${origin} observed\n`;
  const row='ITEM 0 127 128 itm_backpack128 itm_backpack 1 0 0.83 0.83 0 1\n';
  assert.deepEqual(parseReturnLedgerInventory(header+row+'END\n',scope),observed);
  assert.equal(parseReturnLedgerInventory(header+row+'END',scope),undefined);
  assert.equal(parseReturnLedgerInventory(header+row+'END\n',{...scope,nonce:'c'.repeat(32)}),undefined);
  for (const malformed of [row.replace('0.83 0.83','0.83 1'),row.replace('0.83 0.83','NaN 0.83'),
    row.replace(' 1 0 ',' 2 0 '),row.replace('128 itm_backpack128','129 itm_backpack128')])
    assert.throws(()=>parseReturnLedgerInventory(header+malformed+'END\n',scope),/stock inventory proof/);
});

test('ledger refuses unverified condition and commits exactly one new stock lot and private retirement receipt',async t=>{
  const f=await fixture(t), db=new DatabaseSync(f.dbPath);
  try {
    const ledger=openStashReturnLedger(db,{disposable:true,evidence:f.evidence});
    assert.throws(()=>ledger.settle({...observed,condition:undefined}),/new cold observation/);
    assert.throws(()=>ledger.settle({...observed,boot:coldBoot}),/new cold observation/);
    assert.equal(ledger.retired(f.evidence.proof.container.containerId),false);
    db.exec(`CREATE TRIGGER deny_return BEFORE INSERT ON test_native_stash_returns BEGIN SELECT RAISE(ABORT,'fixture rollback'); END`);
    assert.throws(()=>ledger.settle(observed),/fixture rollback/);
    assert.equal(db.prepare('SELECT id FROM inventory_items WHERE id=?').get(operation),undefined);
    db.exec('DROP TRIGGER deny_return');
    const result=ledger.settle(observed);
    assert.equal(result.item.condition,0.83);
    assert.equal(result.item.id,operation);
    assert.notEqual(result.item.id,f.evidence.proof.backpackId);
    assert(ledger.retired(f.evidence.proof.container.containerId));
    assert.deepEqual(ledger.settle(observed),{...result,replayed:true});
    const conflict={...f.evidence,operation:randomUUID()};
    const second=openStashReturnLedger(db,{disposable:true,evidence:conflict});
    assert.throws(()=>second.settle({...observed,operation:conflict.operation}),/Conflicting stock backpack return/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_items').get().n,2);
  } finally {db.close();}
});

test('the same native-backed offer survives a private TCP disconnect and disappears after durable acknowledgement',async t=>{
  const f=await fixture(t);
  const report=await proveStashReturnGear({...f,observed});
  assert.equal(report.gear.condition,0.83);
  assert.equal(report.gear.id,operation);
  assert.equal(report.restartBeforeAck,true);
  assert.equal(report.restartAfterAck,true);
});

test('actual Lua audit validates the saved stock item, condition and retirement, with read-only engine bindings',async t=>{
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  Object.assign(lua.ctx,{origin,boot,lease,nonce,operation,stash});
  lua.ctx.script=readFileSync(new URL('../harness/stash-return-ledger.script',import.meta.url),'utf8');
  await lua.doString(String.raw`
    local files,callbacks={},{}
    function getFS() return {update_path=function(_,_,p) return p end} end
    function RegisterScriptCallback(name, fn) callbacks[name]=fn end
    io={open=function(path,mode)
        if mode=='rb' and files[path] then return {read=function(_,n) return files[path]:sub(1,n) end,close=function() end} end
        if mode=='wb' then
            assert(path=='zonem/stash-return-ledger-output.txt')
            return {write=function(_,...) files[path]=table.concat({...});return true end,close=function() return true end}
        end
    end}
    USE_MARSHAL=true
    local w=string.rep('c',32)
    local actor={id=function() return 0 end,afterFirstUpdate=true,alive=function() return true end}
    db={actor=actor}
    clsid={equ_backpack=171}
    local function section() return 'itm_backpack' end
    local function name() return 'itm_backpack128' end
    local se={parent_id=0,id=128,section_name=section,name=name,condition=0.83}
    local obj={id=function() return 128 end,name=name,section=section,parent=function() return actor end,
        clsid=function() return 171 end,condition=function() return 0.83 end}
    function IsAmmo(item) assert(item==obj);return false end
    actor.iterate_inventory=function(_,fn) fn(nil,obj) end
    function alife() return {object=function(_,id) if id==128 then return se end end,
        iterate_objects=function(_,fn) fn(se) end} end
    level={name=function() return 'l01_escape' end,object_by_id=function(id) if id==128 then return obj end end}
    alife_storage_manager={get_state=function() return {zonem_stash_pickup_return_v1={phase='verified',origin=origin,operation=operation,
        world=w,stash=stash,box=127,returned=128,name=name(),actor=0,section=section(),before=0,items={}}} end}
    function alife_create() error('Unexpected creation') end
    function alife_release() error('Unexpected retirement') end
    assert(loadstring(script))()
    on_game_start()
    files['zonem/worker-epoch.txt']=boot..'\n'
    files['zonem/worker-level.txt']='l01_escape\n'
    files['zonem/stash-return-ledger-flag']=table.concat({'RETURNLEDGER1',boot,lease,w,stash,operation,origin},' ')..'\n'
    function audit(n,bad)
        if bad then se.condition=1 end
        files['zonem/stash-return-ledger-request.txt']=table.concat({'RETURNLEDGER1',boot,lease,n,127,128,name(),0},' ')..'\nEND\n'
        callbacks.actor_on_update()
        return files['zonem/stash-return-ledger-output.txt']
    end
  `);
  assert.deepEqual(parseReturnLedgerInventory(await lua.doString('return audit(nonce)'),scope),observed);
  lua.ctx.nextNonce='e'.repeat(32);
  assert.deepEqual(parseReturnLedgerInventory(await lua.doString('return audit(nextNonce,true)'),{...scope,nonce:lua.ctx.nextNonce}),
    {status:'unverified'});
});
