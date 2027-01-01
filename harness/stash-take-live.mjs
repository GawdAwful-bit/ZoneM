import assert from 'node:assert/strict';
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function receipt(file,peer) {
  const info=lstatSync(file,{throwIfNoEntry:false});
  if (!info) return;
  assert(info.isFile() && info.nlink===1 && info.size<=512,'Invalid Take record');
  const raw=readFileSync(file,'utf8');
  if (!raw.endsWith('\nEND\n')) return;
  const {run,generation,stashId}=peer.scope;
  const [header,body,end,tail,...extra]=raw.split('\n');
  assert(header===['ZM_STASH_USE_PROBE_1',run,generation,stashId].join(' ') &&
    end==='END' && tail==='' && !extra.length,'Foreign Take record');
  const match=/^TAKEN (\d{1,3}) (\d{1,3}) ([01])$/.exec(body);
  assert(match,'Native Take failed: '+body.slice(0,160));
  const [before,after,added]=match.slice(1).map(Number);
  assert(before===peer.inventory && after===before+added && after<=512,'Wrong native inventory delta');
  return {before,after,added};
}

// Start only once both real menus have reported the same cell. Keep the
// verifier separate from the callbacks which carry ordinary gameplay.
export async function contestStashTake(clients,{opened,expected,signal}) {
  const {container,items:[item]}=expected;
  assert(clients.length===2 && opened.peers.length===2 && item.section==='bandage');
  const owned=[];
  const peers=clients.map((client,index)=>{
    const visit=opened.peers[index];
    const {scope}=visit;
    assert(scope.characterId===client.welcome.characterId && scope.stashId===container.containerId &&
      /^[a-f0-9]{32}$/.test(scope.run) && !client.takeEvents && client.dir);
    const base=join(client.dir,'stash-use-probe-'+scope.run);
    assert.equal(visit.report,base+'.result');
    assert(!lstatSync(base+'.taken',{throwIfNoEntry:false}),'Stale take receipt');
    return {client,base,visit,events:[]};
  });
  assert.notEqual(peers[0].visit.scope.characterId,peers[1].visit.scope.characterId);
  function trigger(suffix) {
    for(const p of peers){
      const file=p.base+suffix,data=p.visit.scope.run+'\n';
      writeFileSync(file,data,{flag:'wx'});
      owned.push({file,data});
    }
  }
  try {
    signal.throwIfAborted();
    for(const p of peers) p.client.takeEvents=p.events;
    trigger('.go');
    let finishing=false;
    for(;;) {
      signal.throwIfAborted();
      for (const p of peers) {
        const {scope}=p.visit;
        assert(p.client.welcome.characterId===scope.characterId,'Claimant changed during Take');
        for(const event of p.events.splice(0)) {
          if(event.type==='native') {
            if(event.stash?.action==='take'){
              const {request,...fields}=event.stash;
              assert(!p.request && uuid.test(request),'Duplicate or malformed Take request');
              assert.deepEqual(fields,{action:'take',itemId:item.id,itemRevision:item.revision,
                containerId:container.containerId,containerRevision:container.revision});
              p.request=request;
            }
            if(p.delivery && event.received?.includes(p.delivery)) p.ack=true;
          } else if(event.type==='stash-result' && event.action==='take') {
            assert(!p.result && p.request && p.request===event.request && event.generation===scope.generation);
            if(event.ok) {
              assert.equal(event.item.id,item.id);
              assert.equal(event.item.revision,item.revision+1);
              assert.equal(event.container.revision,container.revision+1);
            } else assert(['STASH_CLAIM_BUSY','CONTAINER_CHANGED','STASH_ITEM_UNAVAILABLE','ITEM_CHANGED'].includes(event.code),
              'Unexpected losing response '+event.code);
            p.result=event;
          } else if(event.type==='scene') {
            const lots=(event.rewards??[]).filter(row=>row.section==='bandage');
            if (lots.length) {
              assert(lots.length===1 && lots[0].count===1 && uuid.test(lots[0].id) && lots[0].id!==item.id);
              assert(!p.delivery || p.delivery===lots[0].id,'Duplicate reward');
              p.delivery=lots[0].id;
              p.cleared=false;
            } else if(p.ack) p.cleared=true;
          }
        }
        p.inventory??=receipt(p.base+'.taken',p.visit);
      }
      if(peers.every(p=>p.result)){
        assert.notEqual(peers[0].request,peers[1].request);
        const winners=peers.filter(p=>p.result.ok===true);
        assert.equal(winners.length,1,'Expected a single successful Take');
        const winner=winners[0], loser=peers.find(p=>p!==winner);
        assert(!loser.delivery,'The losing client received a reward');
        if(winner.cleared && !finishing){trigger('.finish');finishing=true;}
        if(finishing && peers.every(p=>p.inventory)){
          assert(winner.cleared && winner.inventory.added===1 && loser.inventory.added===0,'Wrong native recipient');
          return {itemId:item.id,winner:winner.client.id,delivery:winner.delivery,
            peers:peers.map(p=>({player:p.client.id,request:p.request,ok:p.result.ok,
              reason:p.result.code,inventory:p.inventory}))};
        }
      }
      await delay(40,undefined,{signal});
    }
  } finally {
    for(const p of peers) delete p.client.takeEvents;
    for(const {file,data} of owned){
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if(stat?.isFile() && stat.nlink===1 && stat.size===data.length && readFileSync(file,'utf8')===data) unlinkSync(file);
    }
  }
}
