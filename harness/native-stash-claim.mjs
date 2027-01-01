import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createPopulation } from '../src/population.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { openCustodyLiveChannel, stageCustodyLive } from './custody-live.mjs';
import { claimWorkerManifest, openStashClaimWorker, stageStashClaimWorker } from './stash-claim-worker.mjs';
import { openStashCustody } from './stash-custody.mjs';
import { openStashWorker, openStashWorld, stageStashHost } from './stash-world.mjs';

const anchor=cordonSpawn(0), level=anchor.level;
const stock={section:'bandage',count:1,ammo:0,condition:1};
const pack={...stock,section:'itm_backpack'};
const usage='Usage: node harness/native-stash-claim.mjs GAME_DIRECTORY NEW_WORKER_DIRECTORY --live';
const withheld='STASH_TRIAL_WITHHELD_CHECKPOINT';
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const selected=(keys,row)=>Object.fromEntries(keys.map(key=>[key,row[key]]));

function plan({source,destination,live}={}) {
  if (live!==true || !source || !destination || typeof source!=='string' || typeof destination!=='string') throw Error(usage);
  const game=realpathSync(resolve(source)), root=resolve(destination), rel=relative(game,root);
  assert(rel && (isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep)) && stat(game)?.isDirectory() && !stat(root),
    'Use a new disposable destination outside the source game');
  return {game,root};
}

function read(path) {
  try {return readFileSync(path,'utf8');}
  catch (error) {if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;}
}

async function ready(host,signal) {
  const population=createPopulation(level);
  let previous;
  const deadline=performance.now()+90_000;
  while (performance.now()<deadline) {
    signal?.throwIfAborted();
    assert(host.child.exitCode==null && host.child.signalCode==null,'Worker exited during native stash claim setup');
    const failure=read(join(host.dir,'worker-error.txt'));
    if (failure) throw Error('Native worker: '+failure);
    const frame=read(join(host.dir,'population-out.txt')), now=performance.now();
    if (population.ingest(frame,now) && population.view(anchor,now).length) {
      const seq=Number(frame.split('\n',1)[0]);
      if (previous!==undefined && seq>previous) return;
      previous=seq;
    }
    await delay(100,undefined,{signal});
  }
  throw Error('Timed out waiting for two native Cordon population frames');
}

export async function runNativeStashClaim(options,{signal,progress=console.log}={}) {
  const {game,root}=plan(options);
  signal?.throwIfAborted();
  const report={ok:false,checks:[],workerPids:[],releaseRequests:0,retirementSaves:[]};
  const cleanup=[];
  const sessions=new Map(), ownerHandle={}, alphaHandle={}, bravoHandle={};
  let rootOwned,db,world,host,worker,custodyChannel,claimChannel,authority,failure;
  const mark=text=>{report.checks.push(text);progress('PASS '+text);};
  function open() {
    db=new DatabaseSync(join(root,'stash-claim-live.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    world=openWorld(db);
  }
  async function boot() {
    signal?.throwIfAborted();
    host=await startWorker(root,{level,persist:true});
    report.workerPids.push(host.child.pid);
    await ready(host,signal);
    worker=openStashWorker(host,{level});
  }
  async function stop() {
    let error;
    for (const channel of [custodyChannel,claimChannel,worker]) {
      try {await channel?.close();} catch (cause) {error ??=cause;}
    }
    custodyChannel=claimChannel=worker=undefined;
    if (host) {
      try {await host.stop();} catch (cause) {error ??=cause;}
      if (host.child.exitCode!=null || host.child.signalCode!=null) host=undefined;
    }
    if (error) throw error;
  }
  function setupWorld(canSpend=()=>false) {
    return openStashWorld(db,{enabled:true,worldId:world.worldId,liveSession:key=>sessions.get(key),
      placement:()=>anchor,reachable:(live,target)=>distance(target,anchor)<0.85 && distance(live.pose,target)<3,
      canSpend,workerFor:map=>map===level ? worker : undefined});
  }
  function makeClaims(stashes,native) {
    return openStashClaims(db,{enabled:true,worldId:world.worldId,liveSession:key=>sessions.get(key),
      readApproved:stashes.read,reachable:(live,target,verb)=>verb==='take' && distance(target,anchor)<0.85,
      nativeFor:map=>map===level ? native : undefined,deliverable:item=>item.section===stock.section,timeout:10000});
  }

  try {
    provisionWorker(game,root);
    rootOwned=true;
    cleanup.push(stageStashHost(root,{disposable:true}));
    cleanup.push(stageCustodyLive(root));
    cleanup.push(stageStashClaimWorker(root,{disposable:true}));
    open();
    for (const [handle,id,pose] of [[ownerHandle,'fixture',anchor],[alphaHandle,'alpha',anchor],[bravoHandle,'bravo',cordonSpawn(1)]])
      sessions.set(handle,{active:true,characterId:world.character(id).id,pose:{...pose,id}});
    world.checkpoint(sessions.values());
    const owner=sessions.get(ownerHandle), alpha=sessions.get(alphaHandle), bravo=sessions.get(bravoHandle);
    const inventory=openInventory(db,{isStockSection:section=>[pack.section,stock.section].includes(section)});
    const backpackId=randomUUID(), itemId=randomUUID(), run=randomUUID();
    await boot();

    // The stock stash comes from one authoritatively projected and retired
    // backpack on the native worker actor, as in the existing custody control.
    const scope={worldId:world.worldId,characterId:owner.characterId,generation:randomUUID(),
      processEpoch:randomUUID(),run,level};
    custodyChannel=openCustodyLiveChannel(host,scope,signal);
    inventory.grant(owner.characterId,backpackId,pack);
    const gear=world.liveInventory(owner.characterId,run);
    assert.deepEqual(gear.next(),[{id:backpackId,...pack}]);
    const bound=await custodyChannel.project({backpackId,revision:0});
    gear.acknowledge([backpackId]);
    const runtime={retire(cmd) {
      assert(custody.authorization(cmd),'Backpack retirement is not authorized');
      return custodyChannel.retire(cmd);
    },observe:cmd=>custodyChannel.observe(cmd),checkpoint:()=>host.snapshot()};
    const custody=openStashCustody(db,{enabled:true,worldId:world.worldId,timeout:15000,
      nativeFor:()=>runtime,exclusive:binding=>binding.backpackId===bound.backpackId && binding.bagNativeId===bound.bagNativeId});
    assert(custody.registerProjection(bound));
    const placeRequest={request:'claim-native-fixture',backpackId,revision:0};
    assert((await custody.resolveCustody({...bound,request:placeRequest.request},{signal}))?.exclusive);
    assert(custody.permitRequest(owner,placeRequest));
    const stashes=setupWorld(custody.canSpend);
    const placed=await stashes.place(ownerHandle,placeRequest);
    assert(!placed.items.length && inventory.depletion.hasConsumption(backpackId));
    custodyChannel.close(); custodyChannel=undefined;
    mark('one stock stash placed with one native backpack spend');

    // Seed only this disposable trial. A real stock child is stored under the
    // existing box and tagged against one exact independently created ledger lot.
    const ledger=openContainers(db,{authorize:()=>true});
    inventory.grant(owner.characterId,itemId,stock);
    ledger.transfer(owner.characterId,'seed-claim-native-fixture',[{itemId,revision:0,
      from:{characterId:owner.characterId},to:placed.container}]);
    const seed={itemId,containerId:placed.container.containerId,boxNativeId:placed.nativeId};
    claimChannel=openStashClaimWorker(host,{root,worldId:world.worldId,level,disposable:true,signal,
      authorize:command=>authority?.authorization(command)===true,
      approveSeed:command=>Object.keys(seed).every(key=>seed[key]===command[key]) &&
        ledger.list(owner.characterId,placed.container).items.some(row=>row.id===itemId && row.revision===1 &&
          Object.keys(stock).every(field=>row[field]===stock[field])),
    });
    const seeded=await claimChannel.seed(seed);
    assert.equal(seeded.status,'seeded');
    await host.snapshot();
    const before=await stashes.read(alphaHandle,seed.containerId);
    assert.equal(before.items.length,1);
    assert.equal(before.items[0].id,itemId);
    assert.equal(before.items[0].nativeId,seeded.nativeId);
    report.seed={container:before.container,item:seeded};
    mark('native box and ledger agree on one existing stock bandage');

    const input={request:randomUUID(),containerId:seed.containerId,containerRevision:before.container.revision,
      itemId,itemRevision:before.items[0].revision};
    function uncredited() {
      assert(!inventory.owned(alpha.characterId).some(item=>item.id===itemId));
      assert(!inventory.owned(bravo.characterId).some(item=>item.id===itemId));
      assert.equal(ledger.list(owner.characterId,placed.container).items[0]?.id,itemId);
    }
    let inject=true;
    const native={epoch:claimChannel.epoch,
      retire(command) {uncredited(); report.releaseRequests++; return claimChannel.retire(command);},
      async observe(command) {uncredited(); return claimChannel.observe(command);},
      async snapshot(command) {
        uncredited();
        const saved=await claimChannel.snapshot(command);
        uncredited();
        report.retirementSaves.push(saved.stem);
        if (inject) throw Object.assign(Error('Trial interrupted after the first published save'),{code:withheld});
        return saved;
      },
    };
    authority=makeClaims(stashes,native);
    await assert.rejects(authority.claim(alphaHandle,input),{code:withheld});
    uncredited();
    assert(authority.blocked(seed.containerId));
    await assert.rejects(authority.claim(bravoHandle,{...input,request:randomUUID()}),{code:'STASH_CLAIM_BUSY'});
    mark('native retirement and one save leave both recipients uncredited');

    inject=false;
    authority=makeClaims(stashes,native);
    const result=await authority.claim(alphaHandle,input);
    assert.equal(result.item.id,itemId);
    assert.equal(result.item.revision,input.itemRevision+1);
    assert.deepEqual(selected(Object.keys(stock),result.item),stock);
    assert.equal(report.releaseRequests,1);
    assert.notEqual(report.retirementSaves.at(-1),report.retirementSaves.at(-2));
    assert.equal(db.prepare('SELECT checkpoint FROM stash_claims WHERE item_id=?').get(itemId).checkpoint,
      claimWorkerManifest(root,level).stem);
    assert.deepEqual((await stashes.read(bravoHandle,seed.containerId)).items,[]);
    report.result=result;
    mark('observation-only retry credits the exact lot after two distinct saves');

    await stop();
    report.restartSave=claimWorkerManifest(root,level).stem;
    db.close(); db=undefined;
    open();
    await boot();
    assert.equal(claimWorkerManifest(root,level).stem,report.restartSave);
    const restored=setupWorld();
    const view=await restored.read(bravoHandle,seed.containerId);
    assert.deepEqual(view.container,result.container);
    assert.deepEqual(view.items,[]);
    const replay=await makeClaims(restored).claim(alphaHandle,input);
    assert.deepEqual(replay,{...result,replayed:true});
    const rows=db.prepare('SELECT owner, revision FROM inventory_items WHERE id=?').all(itemId);
    assert.equal(rows.length,1);
    assert.equal(rows[0].owner,alpha.characterId);
    assert.equal(rows[0].revision,result.item.revision);
    assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_items').get().n,2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stash_claims').get().n,1);
    assert.equal(report.releaseRequests,1);
    mark('cold worker reload preserves the empty box and one replayable ledger credit');
  } catch (error) {failure=error;}
  finally {
    try {await stop();} catch (error) {failure ??=error;}
    try {db?.close();} catch (error) {failure ??=error;}
    if (!host) for (const remove of cleanup.reverse()) {
      try {remove();} catch (error) {failure ??=error;}
    }
    report.ok=!failure;
    if (failure) report.error=failure.message;
    if (rootOwned) writeFileSync(join(root,'stash-claim-live-report.json'),JSON.stringify(report,null,2)+'\n');
  }
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{live:{type:'boolean'}}});
  const [source,destination,...extra]=positionals;
  if (extra.length) throw Error(usage);
  const control=new AbortController();
  process.once('SIGINT',()=>control.abort(Error('Native stash claim trial interrupted')));
  process.once('SIGTERM',()=>control.abort(Error('Native stash claim trial stopped')));
  await runNativeStashClaim({source,destination,live:values.live},{signal:control.signal});
}
