import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';
import { fenceStashViews, withStashClaimScene } from '../src/stash-claim-scene.mjs';

const stock={section:'bandage',count:1,ammo:0,condition:1};
const position={level:'l01_escape',x:0,y:0,z:2};

function fixture(t, beforeRead) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world=openWorld(db);
  const peers=['alpha','bravo','fixture'].map(id=>({active:true,characterId:world.character(id).id,pose:{id,...position}}));
  world.checkpoint(peers);
  const [alpha,bravo,source]=peers;
  const inventory=openInventory(db,{isStockSection:name=>name===stock.section});
  const ledger=openContainers(db,{authorize:()=>true});
  const itemId=randomUUID(), containerId=randomUUID();
  const ref={worldId:world.worldId,level:position.level,containerId};
  ledger.register(ref);
  inventory.grant(source.characterId,itemId,stock);
  ledger.transfer(source.characterId,'deposit-fixture',[{itemId,revision:0,from:{characterId:source.characterId},to:{...ref,revision:0}}]);
  const input={request:randomUUID(),containerId,containerRevision:1,itemId,itemRevision:1};
  let absent=false, retires=0, snaps=0, observeFault=false, retireHook;
  const channel={epoch:randomUUID(),async retire(command) {
    assert.equal(command.boxNativeId,31);
    assert.equal(command.itemNativeId,32);
    assert.equal(command.itemId,itemId);
    assert(db.prepare('SELECT 1 FROM stash_claims WHERE item_id=? AND result IS NULL').get(itemId));
    assert(claim.authorization(command));
    assert(!claim.authorization({...command,operation:randomUUID()}));
    retires++;
    absent=true;
    await retireHook?.();
    return 'pending';
  },async observe(command) {
    if (absent) return {...command,status:'retired',operation:observeFault?randomUUID():command.operation};
  },async snapshot() {return {stem:'save_'+ ++snaps};}};
  const raw={
    nearby:()=>[{container:ref,position}],
    async read(handle,id) {
      if (id!==containerId) return;
      if (beforeRead) await beforeRead();
      const content=ledger.list(handle.characterId,ref);
      if (absent && content.items.length) throw Error('Unverified native contents');
      return {...content,nativeId:31,items:content.items.map(item=>({...item,nativeId:32})),position};
    },
  };
  const options={enabled:true,worldId:world.worldId,liveSession:handle=>handle,readApproved:raw.read,
    reachable:()=>true,nativeFor:()=>channel,deliverable:lot=>lot.section===stock.section,timeout:15};
  const claim=openStashClaims(db,options);
  return {db,world,source,ref,ledger,inventory,alpha,bravo,input,channel,raw,options,
    claim,counts:()=>[retires,snaps],
    halt(fn) {retireHook=fn;}, wrongProof(value) {observeFault=value;}};
}

test('only one withdrawal reads a box before reservation and a failed read releases it', async t=>{
  const barrier=Promise.withResolvers();
  let reads=0;
  const f=fixture(t,()=>++reads===1 ? barrier.promise : undefined);
  const claims=f.claim;
  const first=claims.claim(f.alpha,f.input);
  await assert.rejects(claims.claim(f.bravo,{...f.input,request:randomUUID()}),{code:'STASH_CLAIM_BUSY'});
  assert.equal(reads,1);
  barrier.reject(Error('Unverified native contents'));
  await assert.rejects(first,/Unverified native contents/);
  assert.deepEqual(f.counts(),[0,0]);
  assert.equal((await claims.claim(f.bravo,f.input)).item.id,f.input.itemId);
  assert.equal(reads,2);
  assert.deepEqual(f.counts(),[1,2]);
});

test('competing stock takes fence the box and commit one existing lot after the checkpoint', async t=>{
  const f=fixture(t);
  const views=fenceStashViews(f.raw,f.claim);
  const start=Promise.withResolvers(), finish=Promise.withResolvers();
  f.halt(()=>{start.resolve();return finish.promise;});
  const scene=withStashClaimScene({dispatch:()=> 'existing scene',async close() {}},
    {enabled:true,liveSession:f.options.liveSession,claims:f.claim});
  t.after(scene.close);
  assert.equal(scene.dispatch(f.alpha,{type:'scene'},{}),'existing scene');
  const accepted={type:'scene',down:false};
  const message={type:'scene',stash:{action:'take',...f.input}};
  assert.equal(scene.dispatch(f.alpha,message,{...accepted,down:true}),undefined);
  const pending=scene.dispatch(f.alpha,message,accepted);
  try {
    await start.promise;
    assert.deepEqual(f.inventory.owned(f.alpha.characterId),[]);
    assert.deepEqual(await views.nearby(f.bravo),[]);
    await assert.rejects(views.read(f.bravo,f.input.containerId),{code:'STASH_CLAIM_BUSY'});
    assert.equal((await scene.dispatch(f.bravo,message,accepted)).code,'STASH_CLAIM_BUSY');
    f.alpha.active=false;
  } finally {finish.resolve();}
  assert.equal(await pending,undefined);
  assert.deepEqual(f.counts(),[1,2]);
  assert.equal(f.inventory.owned(f.alpha.characterId)[0].id,f.input.itemId);
  assert.deepEqual(f.inventory.owned(f.bravo.characterId),[]);
  assert.deepEqual((await views.read(f.bravo,f.input.containerId)).items,[]);
  f.alpha.active=true;
  const retry=await scene.dispatch(f.alpha,message,accepted);
  assert.deepEqual(retry,{type:'stash-result',action:'take',request:f.input.request,ok:true,
    container:{...f.ref,revision:2},item:{...stock,id:f.input.itemId,revision:2}});
  assert.equal((await scene.dispatch(f.alpha,{...message,stash:{...message.stash,itemRevision:2}},accepted)).code,'STASH_CLAIM_CONFLICT');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_items').get().n,1);
  assert.deepEqual(f.counts(),[1,2]);
});

test('an interrupted retirement permits observation-only recovery with the original worker epoch', async t=>{
  const f=fixture(t);
  f.halt(()=>{throw Error('Reply lost after native dispatch');});
  await assert.rejects(f.claim.claim(f.alpha,f.input),/Reply lost/);
  const reopened=openStashClaims(f.db,f.options);
  const epoch=f.channel.epoch;
  f.channel.epoch=randomUUID();
  await assert.rejects(reopened.recover(f.alpha.characterId,f.input.request),{code:'STASH_WORKER_CHANGED'});
  f.channel.epoch=epoch;
  f.wrongProof(true);
  await assert.rejects(reopened.recover(f.alpha.characterId,f.input.request),{code:'STASH_RETIREMENT_UNVERIFIED'});
  assert(reopened.blocked(f.ref.containerId));
  assert.deepEqual(f.counts(),[1,0]);
  f.wrongProof(false);
  assert.equal((await reopened.recover(f.alpha.characterId,f.input.request)).item.id,f.input.itemId);
  assert.deepEqual(f.counts(),[1,2]);
  assert.equal(reopened.blocked(f.ref.containerId),false);
});

test('foreign input, stale revision, untrusted reach and an existing projection fail before retirement', async t=>{
  const f=fixture(t);
  await assert.rejects(f.claim.claim(f.alpha,{...f.input,nativeId:32}),{code:'INVALID_STASH_CLAIM'});
  await assert.rejects(f.claim.claim(f.alpha,{...f.input,containerRevision:0}),{code:'CONTAINER_CHANGED'});
  f.alpha.pose={...position,x:4};
  await assert.rejects(f.claim.claim(f.alpha,f.input),{code:'STASH_OUT_OF_REACH'});
  f.alpha.pose=position;
  f.db.prepare('INSERT INTO projected_items VALUES (?,?,?)').run(f.input.itemId,f.source.characterId,'old-run');
  await assert.rejects(f.claim.claim(f.alpha,f.input),{code:'STASH_ITEM_UNAVAILABLE'});
  assert.deepEqual(f.counts(),[0,0]);
  assert.equal(f.claim.blocked(f.ref.containerId),false);
});

test('a view crossing a complete claim is withdrawn even after its reservation clears', async t=>{
  const f=fixture(t);
  const earlier=await f.raw.read(f.bravo,f.input.containerId);
  const slow=Promise.withResolvers();
  const views=fenceStashViews({...f.raw,read:()=>slow.promise},f.claim);
  const result=views.read(f.bravo,f.input.containerId);
  await f.claim.claim(f.alpha,f.input);
  assert.equal(f.claim.blocked(f.input.containerId),false);
  slow.resolve(earlier);
  await assert.rejects(result,{code:'STASH_CLAIM_BUSY'});
});

test('the worker releases only the exact tagged native child and independently checks its later absence', async t=>{
  const lua=await Lua.create();
  t.after(()=>lua.global.close());
  lua.ctx.script=readFileSync(new URL('../dedicated/zonem_stash_claim.script',import.meta.url),'utf8');
  for (const key of ['request','containerId','itemId','characterId','epoch','operation']) lua.ctx[key]=randomUUID();
  lua.ctx.worldId='a'.repeat(32);
  const result=await lua.doString(String.raw`
    local now,releases,allowed=10,0,false
    USE_MARSHAL=true
    function time_global() return now end
    local command={request=request,containerId=containerId,containerRevision=1,itemId=itemId,itemRevision=1,
        section='bandage',count=1,ammo=0,condition=0.75,x=0,y=0,z=2,worldId=worldId,level='l01_escape',characterId=characterId,
        epoch=epoch,boxNativeId=31,itemNativeId=32,operation=operation}
    local box={id=31,parent_id=65535,position={x=0,y=0,z=2},name=function() return 'stock_stash' end,
        section_name=function() return 'inv_backpack' end,clsid=function() return 55 end}
    local bag={id=32,parent_id=31,condition=0.75,name=function() return 'bandage_32' end,
        section_name=function() return 'bandage' end}
    local objects={[31]=box,[32]=bag}
    local identity=worldId..':'..containerId
    local saved={se_object={
        [31]={name='stock_stash',zonem_worker_stash_v1=identity},
        [32]={name='bandage_32',zonem_worker_stash_lot_v1=identity..':'..itemId},
    },zonem_worker_stash_world_v1={id=worldId,records={[containerId]={state='ready',map='l01_escape',nativeId=31,name='stock_stash'}}}}
    alife_storage_manager={get_state=function() return saved end}
    function alife() return {object=function(_,id) return objects[id] end,
        iterate_objects=function(_,fn) for _,object in pairs(objects) do if fn(object) then break end end end} end
    local online_parent=41
    local online={name=bag.name,section=bag.section_name,id=function() return 32 end,
        parent=function() return {id=function() return online_parent end} end}
    local retained_in_box=false
    local online_box={iterate_inventory_box=function(_,fn) if retained_in_box then fn(nil,{id=function() return 32 end}) end end}
    level={name=function() return 'l01_escape' end,object_by_id=function(id) if id==31 then return online_box else return online end end}
    function IsInvbox(obj,cls) return obj==online_box or cls==55 end
    function alife_release(object) assert(object==bag); releases=releases+1 end
    assert(loadstring(script))()
    local ctl=assert(attach({enabled=true,epoch=epoch,authorize=function(cmd) return allowed and cmd.operation==operation end}))
    assert(ctl.retire(command)=='unavailable')
    allowed=true
    assert(ctl.retire(command)=='unavailable')
    online_parent=31
    assert(ctl.retire(command)=='pending' and releases==1)
    assert(ctl.retire(command)=='pending' and releases==1)
    assert(not ctl.observe(command))
    now=11; objects[32]=nil
    assert(not ctl.observe(command))
    online=nil; retained_in_box=true
    assert(not ctl.observe(command))
    retained_in_box=false
    local proof=assert(ctl.observe(command))
    assert(proof.status=='retired' and proof.operation==operation and proof.boxNativeId==31)
    command.epoch=request
    assert(not ctl.observe(command) and ctl.retire(command)=='unavailable')
    return releases
  `);
  assert.equal(result,1);
});
