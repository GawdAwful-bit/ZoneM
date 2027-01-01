import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openContainers } from '../src/containers.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';

const stock={section:'bandage',count:1,ammo:0,condition:1};
const position={level:'l01_escape',x:0,y:0,z:0};
const gearOptions={stashReceipts:true};

function fixture(t,{item=stock}={}) {
  const root=mkdtempSync(join(resolve('.'),'.zonem-stash-gear-'));
  const filename=join(root,'world.sqlite');
  let db, world;
  function reopen() {
    db?.close();
    db=new DatabaseSync(filename);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    world=openWorld(db);
    return world;
  }
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true,maxRetries:3});});
  reopen();
  const [owner,player,rival]=['owner','player','rival'].map(id=>({active:true,characterId:world.character(id).id,pose:{...position,id}}));
  world.checkpoint([owner,player,rival]);
  const id=randomUUID(), containerId=randomUUID();
  const ref={worldId:world.worldId,level:position.level,containerId};
  world.confirmLoot(owner.characterId,{...item,id});
  world.loot.acknowledge(owner.characterId,[id]);
  const boxes=openContainers(db,{authorize:()=>true});
  const container=boxes.register(ref);
  boxes.transfer(owner.characterId,'stash-seed',[{itemId:id,revision:0,from:{characterId:owner.characterId},to:container}]);
  const input={request:randomUUID(),itemId:id,itemRevision:1,containerId,containerRevision:1};
  let retire=0, saves=0;
  const native={epoch:randomUUID(),async retire(){retire++;return 'pending';},
    async observe(command){return {...command,status:'retired'};},async snapshot(){return {stem:'save_'+ ++saves};}};
  const claims=openStashClaims(db,{enabled:true,worldId:world.worldId,liveSession:handle=>handle,
    readApproved:async handle=>({...boxes.list(handle.characterId,ref),position,nativeId:11,items:[{id,...item,nativeId:12,revision:1}]}),
    reachable:()=>true,nativeFor:()=>native,deliverable:()=>true,recipientDelivery:true});
  return {get db(){return db;},get world(){return world;},id,owner,player,rival,input,claims,reopen,retire:()=>retire};
}

test('an active ordinary gear session gets one acknowledged projection without a new loot or inventory lot',async t=>{
  const f=fixture(t);
  const player=f.player.characterId, rival=f.rival.characterId;
  const gear=f.world.liveInventory(player,'native-one',undefined,undefined,gearOptions);
  assert.deepEqual(gear.next(),[]);
  const claimed=await f.claims.claim(f.player,f.input);
  assert.equal(claimed.item.id,f.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_items').get().n,1);
  const [row]=gear.next();
  assert.notEqual(row.id,f.id);
  assert.deepEqual(row,{id:row.id,...stock});
  assert.deepEqual(gear.next(),[row]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery_attempt').get().n,1);
  assert((await f.claims.claim(f.player,f.input)).replayed);
  assert.deepEqual(gear.next(),[row]);
  assert.equal(f.retire(),1);
  const other=f.world.liveInventory(rival,'native-one',undefined,undefined,gearOptions);
  assert.deepEqual(other.next(),[]);
  other.acknowledge([row.id]);
  assert.deepEqual(gear.next(),[row]);
  gear.acknowledge([row.id,row.id]);
  assert.deepEqual(gear.next(),[]);
  assert.deepEqual({...f.db.prepare('SELECT * FROM projected_items').get()},
    {item_id:f.id,character_id:player,run:'native-one'});
  assert.deepEqual({...f.db.prepare('SELECT id,character_id,acknowledged FROM loot_receipts').get()},
    {id:f.id,character_id:f.owner.characterId,acknowledged:1});
});

test('a process reopen repeats the same unacknowledged receipt, while a fresh game gets its own receipt',async t=>{
  const f=fixture(t);
  const player=f.player.characterId;
  await f.claims.claim(f.player,f.input);
  const first=f.world.liveInventory(player,'native-one',undefined,undefined,gearOptions);
  const [offer]=first.next();
  const other=f.reopen();
  const resumed=other.liveInventory(player,'native-one',undefined,undefined,gearOptions);
  assert.deepEqual(resumed.next(),[offer]);
  resumed.acknowledge([offer.id]);
  const loaded=f.reopen();
  assert.deepEqual(loaded.liveInventory(player,'native-one',undefined,undefined,gearOptions).next(),[]);
  const cold=loaded.liveInventory(player,'native-two',undefined,undefined,gearOptions);
  const [now]=cold.next();
  assert.notEqual(now.id,offer.id);
  assert.notEqual(now.id,f.id);
  const stale=loaded.liveInventory(player,'native-one',undefined,undefined,gearOptions);
  stale.acknowledge([now.id,offer.id]);
  assert.deepEqual(stale.next(),[]);
  assert.deepEqual(cold.next(),[now]);
  cold.acknowledge([now.id]);
  assert.deepEqual(cold.next(),[]);
  assert.deepEqual({...f.db.prepare('SELECT * FROM projected_items').get()},
    {item_id:f.id,character_id:player,run:'native-two'});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_items').get().n,1);
});

test('a caller without the receipt capability cannot restore or consume an unprojected managed lot',async t=>{
  const f=fixture(t);
  const player=f.player.characterId;
  const ownedId=randomUUID();
  f.world.confirmLoot(player,{id:ownedId,...stock});
  const legacy=f.world.liveInventory(player,'native-one');
  assert.deepEqual(legacy.next(),[{id:ownedId,...stock}]);
  f.world.loot.acknowledge(player,[ownedId]);
  legacy.acknowledge([ownedId]);
  assert.deepEqual(legacy.track(),['bandage']);
  legacy.observe({bandage:1});
  await f.claims.claim(f.player,f.input);
  assert.deepEqual(legacy.next(),[]);
  assert.deepEqual(legacy.track(),[]);
  legacy.observe({bandage:0});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_consumption').get().n,0);
  const freshLegacy=f.world.liveInventory(player,'native-two');
  assert.deepEqual(freshLegacy.next(),[{id:ownedId,...stock}]);
  assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery_attempt').get(),{__proto__:null,n:0});
});

test('a stock section outside the verified projector is refused before native release',async t=>{
  const f=fixture(t,{item:{...stock,section:'itm_backpack'}});
  await assert.rejects(f.claims.claim(f.player,f.input),{code:'STASH_ITEM_UNAVAILABLE'});
  assert.equal(f.retire(),0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery').get().n,0);
});

test('a rolled back outbox insert keeps the lot in the stash and retry does not repeat retirement',async t=>{
  const f=fixture(t);
  f.db.exec(`CREATE TRIGGER refuse_delivery BEFORE INSERT ON stash_claim_delivery BEGIN
    SELECT RAISE(ABORT,'fixture outbox fault');
  END;`);
  await assert.rejects(f.claims.claim(f.player,f.input),/fixture outbox fault/);
  assert(f.claims.blocked(f.input.containerId));
  assert.deepEqual(f.world.inventory.owned(f.player.characterId),[]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery').get().n,0);
  assert.equal(f.db.prepare('SELECT result FROM stash_claims WHERE item_id=?').get(f.id).result,null);
  f.db.exec('DROP TRIGGER refuse_delivery');
  await f.claims.claim(f.player,f.input);
  assert.equal(f.retire(),1);
  assert.equal(f.world.inventory.owned(f.player.characterId)[0].id,f.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery').get().n,1);
});

test('a cold run supersedes an unacknowledged offer and ignores its delayed acknowledgement',async t=>{
  const f=fixture(t);
  await f.claims.claim(f.player,f.input);
  const player=f.player.characterId;
  const old=f.world.liveInventory(player,'old',undefined,undefined,gearOptions);
  const [before]=old.next();
  const next=f.world.liveInventory(player,'fresh',undefined,undefined,gearOptions);
  const [after]=next.next();
  assert.notEqual(after.id,before.id);
  old.acknowledge([before.id]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM projected_items').get().n,0);
  assert.deepEqual(old.next(),[]);
  next.acknowledge([after.id]);
  assert.equal(f.db.prepare('SELECT run FROM projected_items').get().run,'fresh');
});
