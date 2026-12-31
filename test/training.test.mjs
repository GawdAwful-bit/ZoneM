import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from '../src/server.mjs';
import { connect } from '../client/session.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openTraining } from '../src/training.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';

const accepted={level:'l01_escape',workerEpoch:'1'.repeat(29),seq:5,native:'in_progress',stage:0,
  status:'selected',started:true,artefact:false,returned:false,giverDied:false};
const restored={...accepted,workerEpoch:'2'.repeat(29),seq:1};
const checkpoint='zonem_l01_escape_'+'f'.repeat(32);
const evidence={accepted,restored,checkpoint};
const snapshot={id:'task_fanat_training_1',stage:0,status:'selected'};
const worker='d'.repeat(32);
const account=()=>randomBytes(32).toString('hex');
function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'zonem-training-'));
  const dbPath=join(root,'world.sqlite');
  const db=new DatabaseSync(dbPath);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})});
  const world=openWorld(db), training=openTraining(db);
  const alpha=world.character('alpha').id,bravo=world.character('bravo').id;
  world.checkpoint([alpha,bravo].map((characterId,i)=>({characterId,pose:{id:i?'bravo':'alpha',...cordonSpawn(i)}})));
  const scope={worker,characterId:alpha,workerEpoch:accepted.workerEpoch};
  return {dbPath,training,scope,world,alpha,bravo};
}

test('stock training reservation survives interruption and refuses duplicate dialogue or foreign recovery evidence', t=>{
  const {dbPath,training,scope,world,alpha,bravo}=setup(t);
  const action=training.reserve(scope);
  assert.ok(action);
  const other=new DatabaseSync(dbPath);
  try {
    const concurrent=openTraining(other);
    assert.equal(concurrent.reserve(scope),undefined);
    assert.equal(concurrent.reserve({...scope,characterId:bravo}),undefined);
    assert.equal(concurrent.reserve({...scope,worker:'c'.repeat(32)}),undefined);
    assert.equal(concurrent.snapshot(world.worldId,alpha),undefined);
    for(const bad of [{...evidence,accepted:restored},{...evidence,restored:accepted},
      {...evidence,restored:{...restored,giverDied:true}},{...evidence,checkpoint:'x'},
      {...evidence,restored:{...restored,stage:1}}])
      assert.equal(concurrent.confirm(action,bad),false);
    assert.equal(training.snapshot(world.worldId,alpha),undefined);
    assert.equal(concurrent.confirm(action,evidence),true);
    assert.equal(training.confirm(action,evidence),true);
    assert.equal(training.confirm(action,{...evidence,checkpoint:checkpoint.replaceAll('f','e')}),false);
    assert.equal(training.snapshot(world.worldId,bravo),undefined);
    assert.equal(training.snapshot('other-world',alpha),undefined);
    assert.deepEqual(training.snapshot(world.worldId,alpha),snapshot);
  } finally {other.close()}
});

test('reopened server projects the stock task to the authenticated owner only over TCP', async t=>{
  const {dbPath,training,scope}=setup(t);
  const accounts={alpha:account(),bravo:account()};
  const action=training.reserve(scope);
  const joiners=[];
  for(const resumed of [false,true]) {
    const observer=new DatabaseSync(dbPath);
    const s=await startServer({host:'127.0.0.1',port:0,dbPath,accounts,playtest:true,training:openTraining(observer)});
    try {
      const sessions=Object.keys(accounts).map((id,i)=>{
        const messages=[];
        const session=connect({id,port:s.port,token:accounts[id],build:PLAYTEST},cordonSpawn(i),
          m=>messages.push(m),e=>messages.push({error:e}));
        joiners.push(session);
        return messages;
      });
      for(let i=0;i<200&&!sessions.every(m=>m.some(v=>v.type==='welcome'));i++)await sleep(10);
      const [left,right]=sessions.map(m=>m.find(v=>v.type==='welcome'));
      assert.ok(left && right);
      assert.deepEqual(left.training,resumed?snapshot:undefined);
      assert.equal(right.training,undefined);
      assert.equal(JSON.stringify(left.training??{}).includes(checkpoint),false);
      if(!resumed)assert.equal(training.confirm(action,evidence),true);
    } finally {
      for(const session of joiners.splice(0))session.close();
      await s.close();
      observer.close();
    }
  }
});
