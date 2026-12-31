import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {connectSimulation} from '../src/simulation.mjs';

test('host attacks stay scoped to an active player, zone and session',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zm-combat-'));
  const sim=connectSimulation(dir,'l01_escape',{npcCombat:true});
  t.after(()=>{sim.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})});
  const a={level:'l01_escape',id:'alice',x:0,y:0,z:0}, b={...a,id:'bob',x:1};
  const poll=(p,...args)=>sim.defend(p,performance.now(),...args);
  assert.equal(poll({...a,level:'l02_garbage'}),undefined);
  assert.deepEqual(poll(a),[]);
  assert.deepEqual(poll(b),[]);
  const file=join(dir,'targets.txt');
  for(let i=0;i<50 && !existsSync(file);i++) await wait(30);
  const token=readFileSync(file,'utf8').split('\n')[1].split(' ')[0];
  const deliver=seq=>writeFileSync(join(dir,'attacks.txt'),[
    seq+' '+token+' 88 0.12 1 1 0 0',
    (seq+1)+' '+token+' 88 0.12 15 1 0 0',
    (seq+2)+' '+token+' 88 0.12 1 100 0 0',
    'END',''
  ].join('\n'));
  deliver(1);
  for(let i=0;i<30 && !poll(a).length;i++) await wait(30);
  assert.deepEqual(poll(a),[{seq:1,source:88,power:0.12,type:1,direction:[1,0,0]}]);
  assert.deepEqual(poll(b),[]);
  assert.deepEqual(poll(a,false,1),[]);
  await wait(180);
  assert.deepEqual(poll(a),[]);
  sim.leave('alice');
  poll(a);
  deliver(4);
  await wait(180);
  assert.deepEqual(poll(a),[]);
});
