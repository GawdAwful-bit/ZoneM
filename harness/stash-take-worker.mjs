import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { isDeliverableStashLot } from '../src/persistence.mjs';
import { openStashClaims } from '../src/stash-claim.mjs';
import { claimWorkerManifest, openStashClaimWorker, stageStashClaimWorker } from './stash-claim-worker.mjs';

const stock={section:'bandage',count:1,ammo:0,condition:1};
const itemFields=['id','section','count','ammo','condition','revision'];
const requestFields=['request','containerId','containerRevision','itemId','itemRevision'];
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const same=(fields,a,b)=>!!a && !!b && fields.every(key=>a[key]===b[key]);
const pick=(fields,value)=>Object.fromEntries(fields.map(key=>[key,value[key]]));

export function stageStashTakeWorker(root,{disposable}={}) {
  return stageStashClaimWorker(root,{disposable});
}

export function observeStashTake() {
  const events=[];
  return {
    onEvent(event) {
      if (event?.type==='native' && ['view','take'].includes(event.stash?.action)) {
        events.push(structuredClone({type:event.type,stash:event.stash}));
      } else if (event?.type==='stash-result' && ['view','take'].includes(event.action)) {
        events.push(structuredClone(event));
      }
      if (events.length>160) events.shift();
    },
    events:()=>structuredClone(events),
  };
}

// Start only after the stock empty box has a worker checkpoint and ledger
// registration. Keep native reads unavailable to players until verifySeed.
export async function openPairedStashTakeWorker({db,host,placed,sourceCharacterId,authorize,disposable,signal}={},
  {connect=openStashClaimWorker,manifest=claimWorkerManifest}={}) {
  const {container}=placed ?? {};
  assert(disposable===true && Array.isArray(placed?.items) && !placed.items.length && uuid.test(container?.containerId ?? '') &&
    uuid.test(sourceCharacterId ?? '') && typeof authorize==='function','Take seeding requires one disposable empty stock stash');
  signal?.throwIfAborted();
  const root=join(host.dir,'..','..'), itemId=randomUUID();
  const inventory=openInventory(db,{isStockSection:section=>section===stock.section});
  const ledger=openContainers(db,{authorize:({actor})=>actor===sourceCharacterId});
  inventory.grant(sourceCharacterId,itemId,stock);
  const deposited=ledger.transfer(sourceCharacterId,'stash-take-seed',[{
    itemId,revision:0,from:{characterId:sourceCharacterId},to:container,
  }]);
  const expected=pick(itemFields,deposited.items[0]);
  const seed={itemId,containerId:container.containerId,boxNativeId:placed.nativeId};
  const stockRow=db.prepare('SELECT id,owner,section,count,ammo,condition,revision FROM inventory_items WHERE id=?');
  const claimRows=db.prepare('SELECT character_id,request,checkpoint,result FROM stash_claims WHERE item_id=?');
  const deliveries=db.prepare('SELECT * FROM stash_claim_delivery WHERE item_id=?');
  const attempts=db.prepare('SELECT id,run,revision,acknowledged FROM stash_claim_delivery_attempt WHERE item_id=?');
  const projection=db.prepare('SELECT character_id,run FROM projected_items WHERE item_id=?');
  const lootReceipt=db.prepare('SELECT 1 FROM loot_receipts WHERE id=?');
  const receipt=db.prepare('SELECT result FROM inventory_requests WHERE actor=? AND request=?');
  const seededContainer=deposited.containers[0];
  const report={retirements:0,checkpoints:[]};
  let channel, nativeSeed, verified, closing;
  const nativeWork=new Set();

  function uncredited() {
    const lot=stockRow.get(itemId);
    const claims=claimRows.all(itemId);
    assert(lot?.owner===null && same(itemFields,lot,expected) && claims.length===1 && claims[0].result===null &&
      deliveries.all(itemId).length===0,'Stock stash lot credited before its native retirement checkpoint');
  }

  function match(command) {
    assert(verified && !closing && command.epoch===channel.epoch && command.worldId===container.worldId && command.level===container.level &&
      command.containerId===seed.containerId && command.containerRevision===seededContainer.revision && command.itemId===itemId &&
      command.itemRevision===expected.revision && command.boxNativeId===seed.boxNativeId &&
      command.itemNativeId===nativeSeed.nativeId && isDeliverableStashLot(command),'Worker command differs from the single paired test lot');
  }

  try {
    channel=connect(host,{root,worldId:container.worldId,level:container.level,disposable,signal,
      authorize:command=>{
        match(command);
        return authorize(command)===true;
      },
      approveSeed:command=>!nativeSeed && same(Object.keys(seed),command,seed) &&
        ledger.list(sourceCharacterId,seededContainer).items.some(item=>same(itemFields,item,expected)),
    });
    nativeSeed=await channel.seed(seed);
    assert(nativeSeed.status==='seeded' && nativeSeed.itemId===itemId && nativeSeed.nativeId!==seed.boxNativeId,
      'Worker did not create the exact tagged bandage');
    const saved=await host.snapshot();
    assert.equal(manifest(root,container.level).stem,saved.stem);
    assert.notEqual(saved.stem,placed.checkpoint,'Seed needs a new checkpoint after the empty placement');
    report.seedCheckpoint=saved.stem;
  } catch (error) {
    await channel?.close();
    throw error;
  }

  function runNative(work) {
    const task=Promise.resolve().then(work).finally(()=>nativeWork.delete(task));
    nativeWork.add(task);
    return task;
  }
  const native={epoch:channel.epoch,
    retire(command) {
      match(command); uncredited();
      assert.equal(report.retirements,0,'Duplicate native retirement dispatch');
      report.retirements++;
      return runNative(()=>channel.retire(command));
    },
    observe(command) {match(command); uncredited(); return runNative(()=>channel.observe(command));},
    snapshot(command) {
      match(command); uncredited();
      return runNative(async()=>{
        const saved=await channel.snapshot(command);
        uncredited();
        report.checkpoints.push(saved.stem);
        return saved;
      });
    },
  };

  return {
    expected,
    verifySeed(views) {
      assert(Array.isArray(views) && views.length===2 && views.every(view=>same(Object.keys(seededContainer),view.container,seededContainer) &&
        view.nativeId===seed.boxNativeId && view.items.length===1 && view.items[0].nativeId===nativeSeed.nativeId &&
        same(itemFields,view.items[0],expected)),'Both worker reads must verify the same tagged stock bandage');
      verified=true;
      return {container:{...seededContainer},position:views[0].position,items:[{...expected}]};
    },
    nativeFor:map=>verified && !closing && map===container.level ? native : undefined,
    async verify({peers,observed,live,signal:verifySignal=signal,timeout=25000}={}) {
      assert(verified && peers?.length===2 && observed?.length===2 && typeof live==='function',
        'Take evidence requires both admitted peers and their launcher events');
      const evidence=await waitForPairedStashTake({peers,observed,expected:{container:seededContainer,items:[expected]},
        signal:verifySignal,timeout,acknowledged(winner) {
          const rows=attempts.all(itemId);
          return rows.some(row=>row.acknowledged===1) && winner;
        }});
      const winner=peers[evidence.winner], character=winner.admission.characterId;
      const won=evidence.peers[evidence.winner], claim=claimRows.all(itemId), lot=stockRow.get(itemId);
      assert(claim.length===1 && claim[0].character_id===character && claim[0].request===won.request.request &&
        claim[0].checkpoint===report.checkpoints.at(-1) && report.retirements===1 && report.checkpoints.length===2 &&
        new Set(report.checkpoints).size===2 && !report.checkpoints.includes(report.seedCheckpoint),
      'The paired winner needs one retirement and two distinct post-removal checkpoints');
      assert(lot?.owner===character && same(itemFields,lot,won.result.item),'The original lot must have exactly one owner');
      const job=deliveries.all(itemId), delivery=attempts.all(itemId), current=projection.get(itemId);
      assert(job.length===1 && job[0].character_id===character && job[0].revision===lot.revision && delivery.length===1 &&
        delivery[0].revision===lot.revision && delivery[0].acknowledged===1 && delivery[0].id!==itemId &&
        current?.character_id===character && current.run===delivery[0].run && !lootReceipt.get(itemId),
      'The winner must acknowledge exactly one projection of the same lot');
      const stored=JSON.parse(claim[0].result);
      assert.deepEqual(stored,{container:won.result.container,item:won.result.item});
      const transfer=JSON.parse(receipt.get(character,'stash_claim_'+won.request.request).result);
      assert(transfer.items.length===1 && transfer.items[0].id===itemId && transfer.items[0].owner===character &&
        transfer.containers.length===1 && same(Object.keys(stored.container),transfer.containers[0],stored.container),
      'Missing canonical ownership transfer receipt');
      const loser=peers[1-evidence.winner];
      const empty=await loser.readApproved(seed.containerId,loser.admission,{signal:verifySignal});
      assert(!empty.items.length && empty.nativeId===seed.boxNativeId && empty.container.revision===stored.container.revision,
        'The same worker box must be empty after the verified Take');

      // Replay through the production coordinator on a current authenticated
      // admission. This is an in-process replay, separate from the client gesture.
      const replayClaims=openStashClaims(db,{enabled:true,worldId:container.worldId,liveSession:live,
        readApproved:()=>{throw Error('Replay must not inspect the worker');},reachable:()=>false,
        nativeFor:()=>{throw Error('Replay must not retire another worker item');},deliverable:isDeliverableStashLot,
        recipientDelivery:true});
      const replay=await replayClaims.claim(evidence.winner,pick(requestFields,won.request));
      assert.deepEqual(replay,{...stored,replayed:true});
      assert.equal(deliveries.all(itemId).length,1);
      assert.equal(attempts.all(itemId).length,1);
      return {...report,...evidence,sourceCheckpoint:placed.checkpoint,claimCheckpoint:claim[0].checkpoint,
        itemId,workerBoxId:empty.nativeId,owner:character,delivery:{...delivery[0]},replay};
    },
    close() { return closing ??= Promise.allSettled([...nativeWork]).then(()=>channel.close()); },
  };
}

export async function waitForPairedStashTake({peers,observed,expected,acknowledged,signal,timeout=25000}={}) {
  const {container,items}=expected ?? {};
  assert(peers?.length===2 && observed?.length===2 && items?.length===1 && typeof acknowledged==='function' &&
    Number.isInteger(timeout) && timeout>=100 && timeout<=120000,'Expected one approved lot and two paired launchers');
  const item=items[0];
  const deadline=AbortSignal.timeout(timeout);
  const active=signal ? AbortSignal.any([signal,deadline]) : deadline;
  while (!active.aborted) {
    const rows=observed.map((observer,i)=>{
      const events=observer.events(), scope=peers[i].admission;
      const requests=events.filter(event=>event.type==='native' && event.stash.action==='take');
      if (!requests.length) return;
      assert.equal(new Set(requests.map(event=>event.stash.request)).size,1,'Expected one logical native Take per client');
      const {stash:request}=requests[0];
      assert(uuid.test(request.request) && request.containerId===container.containerId && request.containerRevision===container.revision &&
        request.itemId===item.id && request.itemRevision===item.revision,'Both native Take requests must select the exact verified bandage');
      const opened=events.slice(0,events.indexOf(requests[0])).find(event=>event.type==='stash-result' && event.action==='view' &&
        event.ok===true && event.generation===scope.generation && same(Object.keys(container),event.container,container) &&
        event.items?.length===1 && same(itemFields,event.items[0],item));
      assert(opened,'Native Take needs an earlier approved opening of the same lot');
      const result=events.find(event=>event.type==='stash-result' && event.action==='take' && event.request===request.request &&
        event.generation===scope.generation);
      if (result) return {request,result,characterId:scope.characterId,viewRequest:opened.request};
    });
    if (rows.every(Boolean)) {
      const successes=rows.filter(row=>row.result.ok===true);
      assert(successes.length===1 && rows[0].request.request!==rows[1].request.request &&
        ['STASH_CLAIM_BUSY','CONTAINER_CHANGED','ITEM_CHANGED','STASH_ITEM_UNAVAILABLE'].includes(rows.find(row=>!row.result.ok)?.result.code),
      'Expected one authoritative Take winner and one contested refusal');
      const winner=rows.indexOf(successes[0]), won=successes[0].result;
      assert(same(itemFields,won.item,{...item,revision:item.revision+1}) &&
        same(Object.keys(container),won.container,{...container,revision:container.revision+1}),
      'The Take response changed the native stock lot or stash identity');
      if (await acknowledged(rows[winner])) return {winner,peers:rows};
    }
    await pause(35,undefined,{signal:active});
  }
  active.throwIfAborted();
}
