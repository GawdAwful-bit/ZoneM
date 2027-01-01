import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { privateStashUsePolicy, stagePrivateStashScene } from '../harness/stash-use-live.mjs';
import { observeStashTake, openPairedStashTakeWorker, waitForPairedStashTake } from '../harness/stash-take-worker.mjs';
import { openContainers } from '../src/containers.mjs';
import { isDeliverableStashLot, openWorld } from '../src/persistence.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';
import { fenceStashViews, withStashClaimScene } from '../src/stash-claim-scene.mjs';
import { createStashScene } from '../src/stash-scene.mjs';

const level='l01_escape', position={level,x:-221,y:-20,z:-168};
const stock={section:'bandage',count:1,condition:1,ammo:0};

test('private staged Take modules are all present and an existing file survives partial copying', t=>{
  const root=mkdtempSync(join(resolve('.'),'.zonem-stash-take-stage-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const src=join(root,'src');
  mkdirSync(src);
  const claim=join(src,'stash-claim.mjs');
  const scene=join(src,'stash-scene.mjs');
  const route=join(src,'stash-claim-scene.mjs');
  writeFileSync(claim,'owned');
  assert.throws(()=>stagePrivateStashScene(root,{disposable:true,take:true}),{code:'EEXIST'});
  assert(existsSync(claim) && !existsSync(scene) && !existsSync(route));
  rmSync(claim);
  stagePrivateStashScene(root,{disposable:true,take:true});
  assert([claim,scene,route].every(existsSync));
});

test('read-only policy remains off and the private permit uses each server instance binding',()=>{
  const accounts=['alpha','bravo'];
  const fixture={reachable:()=>true,workerFor:()=>1,nativeFor:()=>2};
  const readonly=privateStashUsePolicy(accounts,()=>fixture);
  assert.equal(readonly.withdrawals,undefined);
  assert.equal(readonly.reachable({},position,'take'),false);
  const take=privateStashUsePolicy(accounts,()=>fixture,{take:true});
  assert.deepEqual(take.playerIds,accounts);
  assert.equal(take.canSpend(),false);
  assert.equal(take.reachable({},position,'take'),true);
  assert.equal(take.reachable({},position,'place'),false);
  assert.equal(take.withdrawals.nativeFor(level),2);
  assert.equal(take.authorizeTake(1),false);
  take.withdrawals.bindAuthorization(command=>command===1);
  assert.equal(take.authorizeTake(1),true);
  take.withdrawals.bindAuthorization(command=>command===2);
  assert.equal(take.authorizeTake(1),false);
});

test('paired launcher evidence requires the same prior view, two requests and one acknowledged lot', async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const world=openWorld(db);
  const users=['alpha','bravo','seed'].map(id=>({id,pose:{id,...position},characterId:world.character(id).id,active:true}));
  world.checkpoint(users);
  const levels=users.map(user=>({...user.admission,level,worldId:world.worldId,characterId:user.characterId,generation:randomUUID()}));
  const ledger=openContainers(db,{authorize:()=>true});
  const container=ledger.register({worldId:world.worldId,level,containerId:randomUUID()});
  const placed={container,position,items:[],nativeId:32,checkpoint:'placed_save'};
  let seeded, absent=false, current, snapshots=0, closed=0, fixture;
  const host={dir:join(resolve('.'),'test-host','appdata','zonem'),async snapshot() {return current={stem:'save_'+ ++snapshots};}};
  function live(index) {return users[index];}
  async function read(index,id) {
    assert.equal(id,container.containerId);
    const raw=ledger.list(live(index).characterId,container);
    assert.equal(raw.items.length,seeded && !absent ? 1 : 0);
    return {...placed,...raw,items:raw.items.map(item=>({...item,nativeId:41}))};
  }
  const peers=levels.slice(0,2).map((admission,index)=>({admission,readApproved:id=>read(index,id)}));
  const policy=privateStashUsePolicy(users.slice(0,2).map(user=>user.id),()=>fixture,{take:true});
  const raw={read,nearby:async()=>[]};
  const opts={enabled:true,worldId:world.worldId,liveSession:live};
  const claims=openStashClaims(db,{...opts,readApproved:raw.read,reachable:policy.reachable,
    nativeFor:policy.withdrawals.nativeFor,deliverable:isDeliverableStashLot,recipientDelivery:true});
  policy.withdrawals.bindAuthorization(claims.authorization);
  const scene=withStashClaimScene(createStashScene({...opts,stashes:fenceStashViews({...raw,place(){}},claims)}),
    {...opts,claims});
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  const worker=await openPairedStashTakeWorker({db,host,placed,sourceCharacterId:users[2].characterId,
    authorize:policy.authorizeTake,disposable:true},{
    manifest:()=>current,
    connect(_host,settings) {
      return {epoch:randomUUID(),async seed(command) {
        assert(settings.approveSeed(command));
        seeded=true;
        return {status:'seeded',itemId:command.itemId,nativeId:41};
      },async retire(command) {
        assert(settings.authorize(command));
        started.resolve(); await release.promise; absent=true;
        return 'pending';
      },async observe(command) {return absent ? {...command,status:'retired'} : undefined;},
      snapshot:()=>host.snapshot(),close() {closed++;}};
    },
  });
  try {
    assert.equal(worker.nativeFor(level),undefined);
    const expected=worker.verifySeed(await Promise.all(peers.map(peer=>peer.readApproved(container.containerId))));
    fixture={reachable:()=>true,nativeFor:worker.nativeFor};
    assert.equal(policy.withdrawals.nativeFor('l02_garbage'),undefined);
    const observers=peers.map(observeStashTake);
    const accepted={type:'scene',down:false};
    const dispatch=(i,stash)=>scene.dispatch(i,{type:'scene',stash},accepted);
    for (let i=0;i<2;i++) {
      const result=await dispatch(i,{action:'view',request:'verified-view-'+i,containerId:container.containerId});
      observers[i].onEvent({...result,generation:levels[i].generation});
    }
    const take=()=>({action:'take',request:randomUUID(),containerId:container.containerId,containerRevision:expected.container.revision,
      itemId:expected.items[0].id,itemRevision:expected.items[0].revision});
    const requests=[take(),take()];
    requests.forEach((stash,i)=>observers[i].onEvent({type:'native',stash}));
    const pending=dispatch(0,requests[0]);
    try {
      await started.promise;
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stash_claim_delivery').get().n,0);
      const lost=await dispatch(1,requests[1]);
      assert.equal(lost.code,'STASH_CLAIM_BUSY');
      observers[1].onEvent({...lost,generation:levels[1].generation});
    } finally {release.resolve();}
    const winner=await pending;
    observers[0].onEvent({...winner,generation:levels[0].generation});
    const gear=world.liveInventory(users[0].characterId,'trial-run',undefined,undefined,{stashReceipts:true});
    const [reward]=gear.next();
    assert.notEqual(reward.id,expected.items[0].id);
    gear.acknowledge([reward.id]);
    const evidence=await worker.verify({peers,observed:observers,live,timeout:1000});
    assert.equal(evidence.winner,0);
    assert.equal(evidence.delivery.id,reward.id);
    assert.equal(evidence.retirements,1);
    assert.equal(evidence.replay.replayed,true);
    assert.deepEqual(evidence.checkpoints,['save_2','save_3']);
  } finally {
    await scene.close();
    await worker.close();
  }
  assert.equal(closed,1);
});

test('launcher evidence rejects a request for a different lot before any delivery can pass',async()=>{
  const container={containerId:randomUUID(),worldId:'a'.repeat(32),level,revision:1};
  const item={id:randomUUID(),revision:1,...stock};
  const peers=[{admission:{generation:randomUUID()}},{admission:{generation:randomUUID()}}];
  const observed=peers.map(observeStashTake);
  observed[0].onEvent({type:'native',stash:{action:'take',request:randomUUID(),containerId:container.containerId,
    containerRevision:1,itemId:randomUUID(),itemRevision:1}});
  await assert.rejects(waitForPairedStashTake({peers,observed,expected:{container,items:[item]},
    acknowledged:()=>true,timeout:500}),/exact verified bandage/);
});
