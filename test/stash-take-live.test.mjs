import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,existsSync,writeFileSync,rmSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {contestStashTake} from '../harness/stash-take-live.mjs';

for(const fault of ['none','wrong-lot','duplicate','wrong-recipient']) test('take contest evidence '+fault, async t=>{
  const clients=['alpha','bravo'].map(id=>{
    const dir=mkdtempSync(join(tmpdir(),'zonem-contest-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    return {id,dir,welcome:{characterId:randomUUID()}};
  });
  const container={containerId:randomUUID(),revision:1};
  const item={id:randomUUID(),section:'bandage',revision:1};
  const opened={peers:clients.map(c=>{
    const run=randomUUID().replaceAll('-','');
    return {scope:{run,generation:randomUUID(),stashId:container.containerId,characterId:c.welcome.characterId},
      report:join(c.dir,'stash-use-probe-'+run+'.result'),inventory:4};
  })};
  const signal=AbortSignal.timeout(2500);
  const result=contestStashTake(clients,{opened,signal,expected:{container,items:[item]}});
  const delivery=randomUUID();
  for(const [i,c] of clients.entries()){
    const request=randomUUID(), generation=opened.peers[i].scope.generation;
    assert(existsSync(opened.peers[i].report.replace('.result','.go')));
    c.takeEvents.push({type:'native',stash:{request,action:'take',containerId:container.containerId,
      containerRevision:1,itemRevision:1,itemId:fault==='wrong-lot'?randomUUID():item.id}});
    c.takeEvents.push({type:'stash-result',generation,action:'take',request,...(i===0?
      {ok:true,container:{...container,revision:2},item:{...item,revision:2}}:{ok:false,code:'STASH_CLAIM_BUSY'})});
    if(i===0 || fault==='duplicate') c.takeEvents.push({type:'scene',rewards:[{id:delivery,section:'bandage',count:1}]},
      {type:'native',received:[delivery]},{type:'scene'});
  }
  if(fault==='wrong-lot' || fault==='duplicate') await assert.rejects(result,/Expected values|losing client/);
  else {
    while(!existsSync(opened.peers[1].report.replace('.result','.finish'))) await sleep(15,undefined,{signal});
    for(const [i,{scope,report}] of opened.peers.entries()){
      const delta=Number(fault==='wrong-recipient'?i===1:i===0);
      writeFileSync(report.replace('.result','.taken'),['ZM_STASH_USE_PROBE_1',scope.run,scope.generation,scope.stashId].join(' ')+
        '\nTAKEN 4 '+(4+delta)+' '+delta+'\nEND\n');
    }
    if(fault==='none') assert.equal((await result).winner,'alpha');
    else await assert.rejects(result,/Wrong native recipient/);
  }
  assert(clients.every(c=>c.takeEvents===undefined));
  for(const peer of opened.peers) for(const suffix of ['.go','.finish']) assert(!existsSync(peer.report.replace('.result',suffix)));
});
