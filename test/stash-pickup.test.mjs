import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { isDeliverableStashLot, openWorld } from '../src/persistence.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';
import { openStashPickupValidation } from '../src/stash-pickup.mjs';
import { cordonSpawn } from '../src/world.mjs';

const pose = cordonSpawn(0), level = pose.level;
const stock = {section:'bandage',count:1,ammo:0,condition:1};
const backpack = {...stock,section:'itm_backpack'};
const distance = (one,two)=>Math.hypot(one.x-two.x,one.y-two.y,one.z-two.z);

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world = openWorld(db), worldId = world.worldId;
  const [owner,taker,rival] = ['owner','taker','rival'].map(id=>{
    const characterId = world.character(id).id;
    return {active:true,id,characterId,run:'native-'+id,pose:{...pose,id}};
  });
  world.checkpoint([owner,taker,rival]);
  const liveSession = handle => handle?.active ? {...handle,pose:{...handle.pose}} : undefined;
  const inventory = openInventory(db,{isStockSection:section=>['itm_backpack','bandage'].includes(section)});
  const kit = randomUUID();
  inventory.grant(owner.characterId,kit,backpack);
  let box, reads=0, saves=0, release=0, blockRetire, readOverride, allowReach=true;
  const worker = {
    async send(operation,command) {
      if (operation==='probe') return {status:'anchor',position:command.position};
      if (operation==='create') box={status:'ready',position:command.position,nativeId:127,items:[]};
      return structuredClone(box);
    },
    async snapshot() { return {stem:`worker_save_${++saves}`}; },
  };
  const stashes = openStashWorld(db,{enabled:true,worldId,liveSession,placement:()=>pose,
    reachable:(live,target)=>distance(live.pose,target)<1.5,canSpend:()=>true,workerFor:()=>worker});
  const {container:ref} = await stashes.place(owner,{request:'place-once',backpackId:kit,revision:0});
  const ledger = openContainers(db,{authorize:()=>true});
  const workers = {
    epoch:randomUUID(),
    async retire(command) {
      release++;
      await blockRetire?.();
      box.items = box.items.filter(item=>item.id!==command.itemId);
      return 'pending';
    },
    async observe(command) {
      if (!box.items.some(item=>item.id===command.itemId)) return {...command,status:'retired'};
    },
    snapshot:worker.snapshot,
  };
  const claims = openStashClaims(db,{enabled:true,worldId,liveSession,readApproved:stashes.read,
    reachable:()=>true,nativeFor:()=>workers,deliverable:isDeliverableStashLot,recipientDelivery:true});
  const verifier = openStashPickupValidation(db,{enabled:true,worldId,liveSession,
    readApproved:async (handle,id)=>{
      reads++;
      const approved = await stashes.read(handle,id);
      const native = {...approved,liveBox:{nativeId:box.nativeId,section:'inv_backpack',empty:box.items.length===0}};
      return readOverride ? readOverride(native) : native;
    },
    reachable:(_live,_position,action)=>action==='pickup' && allowReach,
  });
  let nativeId=200;
  function deposit() {
    const id=randomUUID();
    inventory.grant(owner.characterId,id,stock);
    const current = ledger.list(owner.characterId,ref).container;
    ledger.transfer(owner.characterId,`deposit_${id}`,[{itemId:id,revision:0,from:{characterId:owner.characterId},to:current}]);
    box.items.push({id,nativeId:nativeId++,...stock});
    return id;
  }
  function doTake(actor,id) {
    const {container,items} = ledger.list(actor.characterId,ref);
    const item = items.find(item=>item.id===id);
    return claims.claim(actor,{request:randomUUID(),containerId:ref.containerId,containerRevision:container.revision,
      itemId:id,itemRevision:item.revision});
  }
  async function takeAndRecord(actor,id) {
    const result = await doTake(actor,id);
    const row = db.prepare('SELECT request FROM stash_claims WHERE item_id=? AND character_id=?').get(id,actor.characterId);
    return {takeRequest:row.request,containerId:ref.containerId,containerRevision:result.container.revision};
  }
  function acknowledge(actor) {
    const gear = world.liveInventory(actor.characterId,actor.run,undefined,undefined,{stashReceipts:true});
    const [offer] = gear.next();
    assert(offer?.id);
    gear.acknowledge([offer.id]);
    return offer.id;
  }
  return {db,owner,taker,rival,kit,ref,deposit,doTake,takeAndRecord,acknowledge,verify:verifier.verify,
    reads:()=>reads,releases:()=>release,block:fn=>{blockRetire=fn;},override:fn=>{readOverride=fn;},allow:value=>{allowReach=value;}};
}

test('only the account that received the final committed stock item can validate the tagged empty stash', async t => {
  const f = await fixture(t);
  await assert.rejects(f.verify(f.taker,{takeRequest:randomUUID(),containerId:f.ref.containerId,containerRevision:0}),
    {code:'INVALID_STASH_PICKUP_REQUEST'});
  const id=f.deposit(), input=await f.takeAndRecord(f.taker,id);
  await assert.rejects(f.verify(f.owner,input),{code:'STASH_PICKUP_TAKE_UNVERIFIED'});
  await assert.rejects(f.verify(f.rival,input),{code:'STASH_PICKUP_TAKE_UNVERIFIED'});
  await assert.rejects(f.verify(f.taker,{...input,quantity:1}),{code:'INVALID_STASH_PICKUP_REQUEST'});
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_DELIVERY_UNCONFIRMED'});
  assert.equal(f.reads(),0);

  const acknowledgement = f.acknowledge(f.taker);
  const first = await f.verify(f.taker,input);
  assert.deepEqual(first.placedFrom,{backpackId:f.kit,revision:0,section:'itm_backpack'});
  assert.equal(first.nativeId,127);
  assert.equal(first.acknowledgement,acknowledgement);
  assert.equal(first.characterId,f.taker.characterId);
  assert.equal(first.placementCheckpoint,'worker_save_2');
  assert.equal(first.takeCheckpoint,'worker_save_4');
  assert(Object.isFrozen(first));
  assert.deepEqual(await f.verify(f.taker,input),first);
  assert.equal(f.releases(),1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_items').get().n,2);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_consumption').get().n,1);

  const fresh = {...f.taker,run:'native-after-reconnect'};
  await assert.rejects(f.verify(fresh,input),{code:'STASH_PICKUP_DELIVERY_UNCONFIRMED'});
  const renewed = f.acknowledge(fresh);
  assert.notEqual(renewed,acknowledgement);
  assert.equal((await f.verify(fresh,input)).acknowledgement,renewed);
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_DELIVERY_UNCONFIRMED'});
});

test('remaining ledger contents, pending native withdrawals and later container revisions withhold pickup', async t => {
  const f = await fixture(t);
  const first=f.deposit(), second=f.deposit();
  const old = await f.takeAndRecord(f.taker,first);
  f.acknowledge(f.taker);
  await assert.rejects(f.verify(f.taker,old),{code:'STASH_PICKUP_NOT_EMPTY'});
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  f.block(async ()=>{entered.resolve(); await finish.promise;});
  const next = f.takeAndRecord(f.rival,second);
  try {
    await entered.promise;
    await assert.rejects(f.verify(f.taker,old),{code:'STASH_CLAIM_BUSY'});
  } finally { finish.resolve(); await next; }
  await assert.rejects(f.verify(f.taker,old),{code:'CONTAINER_CHANGED'});
  const newest = await next;
  f.acknowledge(f.rival);
  assert.equal((await f.verify(f.rival,newest)).characterId,f.rival.characterId);
  assert.equal(f.reads(),1);
});

test('rejects a lost session, changed reach, reused native ID and a stale empty observation', async t => {
  const f = await fixture(t);
  const input = await f.takeAndRecord(f.taker,f.deposit());
  f.acknowledge(f.taker);
  f.allow(false);
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_OUT_OF_REACH'});
  f.allow(true);
  f.override(native=>({...native,nativeId:native.nativeId+1}));
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_NATIVE_UNVERIFIED'});
  f.override(native=>({...native,liveBox:undefined}));
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_NATIVE_UNVERIFIED'});
  f.override(native=>({...native,liveBox:{...native.liveBox,empty:false}}));
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_NATIVE_UNVERIFIED'});
  f.override(native=>{f.taker.active=false; return native;});
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_UNAUTHENTICATED'});
  f.taker.active=true;
  f.override(native=>{f.taker.pose.x+=8; return native;});
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_OUT_OF_REACH'});
  f.taker.pose.x=pose.x;
  f.override(native=>{f.deposit(); return native;});
  await assert.rejects(f.verify(f.taker,input),{code:'CONTAINER_CHANGED'});
  assert.equal(f.releases(),1);
});

test('an empty box and acknowledged take still need the original one-unit placement spend', async t => {
  const f = await fixture(t);
  const input = await f.takeAndRecord(f.taker,f.deposit());
  f.acknowledge(f.taker);
  f.db.prepare('DELETE FROM inventory_consumption WHERE item_id=?').run(f.kit);
  await assert.rejects(f.verify(f.taker,input),{code:'STASH_PICKUP_PLACEMENT_UNVERIFIED'});
  assert.equal(f.reads(),0);
});
