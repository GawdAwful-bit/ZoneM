import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectSimulation, trace } from '../src/simulation.mjs';

const p = { level:'l01_escape', x:0, y:0, z:0, yaw:0, id:'alpha' };
const ray = [0,1.55,0,0,0,1];
test('the host selects the first live body on a plausible player ray and respects static walls', () => {
  const a = {...p, id:'first', z:4, kind:'s', hp:1};
  const b = {...a,id:'second',z:6};
  assert.equal(trace(p,ray,[b,a]),a);
  assert.equal(trace(p,ray,[{...a,hp:0},b]),b);
  assert.equal(trace(p,ray,[a],{clearShot:()=>false}),undefined);
  assert.equal(trace(p,[0,1.55,0,0,0,10],[a]),undefined);
  assert.equal(trace(p,[0,1.55,10,0,0,1],[a]),undefined);
  assert.equal(trace({...p,yaw:Math.PI},ray,[a]),undefined);
  assert.equal(trace(p,ray,[{...a,kind:'m'}]),undefined);
  assert.equal(trace(p,[0,1.5,0,0,-0.24,0.97],[{...a,kind:'m'}]).id,'first');
});

test('competing claims serialize through one private worker and only the first player receives its response', async (t) => {
  const dir=mkdtempSync(join(tmpdir(),'zonem-world-'));
  const sim=connectSimulation(dir);
  t.after(()=>{sim.close();rmSync(dir,{recursive:true,force:true});});
  writeFileSync(join(dir,'population-out.txt'),'1\nn body 0 0 2 0 0 s stalker actors/model -\nEND\n');
  async function until(fn) {
    for(let i=0;i<80;i++){if(fn())return;await sleep(25);}
    assert.fail('Worker timeout');
  }
  await until(()=>sim.ready());
  const action={id:'body'};
  sim.loot({...p,level:'l02_garbage',id:'bravo'},action,performance.now());
  sim.loot({...p,z:10},action,performance.now());
  sim.loot(p,action,performance.now(),{allows:()=>false});
  sim.loot(p,action,performance.now());
  sim.loot({...p,id:'bravo'},action,performance.now());
  await sleep(160);
  assert.equal(readFileSync(join(dir,'commands.txt'),'utf8'),'1 loot body -\n');
  writeFileSync(join(dir,'results.txt'),'1 item bandage 1 0.9 0\n');
  let result;
  await until(()=>(result=sim.collect('alpha')).length);
  assert.deepEqual(result,[{seq:1,section:'bandage',count:1,condition:0.9,ammo:0}]);
  await sleep(160);
  assert.deepEqual(sim.collect('alpha'),[]);
  assert.deepEqual(sim.collect('bravo'),[]);
  assert.equal(readFileSync(join(dir,'commands.txt'),'utf8'),'1 loot body -\n');
});
