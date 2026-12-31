import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectSimulation, trace } from '../src/simulation.mjs';
import { openLoot } from '../src/loot.mjs';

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
  const action={id:'body',type:'loot',seq:1}, other={...p,id:'bravo'};
  const command=()=>{try{return readFileSync(join(dir,'commands.txt'),'utf8').trim()}catch{return ''}};
  const reply=line=>writeFileSync(join(dir,'results.txt'),line+'\n');
  sim.loot({...p,level:'l02_garbage'},action,performance.now());
  sim.loot({...p,z:10},action,performance.now());
  sim.loot(p,action,performance.now(),{allows:()=>false});
  sim.loot(p,{...action,type:'claim',token:'i-77-1'},performance.now());
  await sleep(120);
  assert.equal(command(),'');
  sim.loot(p,action,performance.now());
  sim.loot(other,action,performance.now());
  await until(()=>command()==='1 inspect body -');
  reply('1 list i-77-1,bandage,1');
  await sleep(120);
  assert.equal(command(),'1 inspect body -');
  reply('1 list i-77-1,bandage,1,0.9,0');
  await until(()=>command()==='2 inspect body -');
  reply('2 list i-77-1,bandage,1,0.9,0');
  const view=pose=>sim.inspectState(pose,performance.now(),false);
  await until(()=>view(other)?.rows?.length);
  assert.deepEqual(view(p).rows,view(other).rows);
  const claim={...action,type:'claim',seq:2,token:'i-77-1'};
  for(const actor of [p,other]) sim.loot(actor,claim,performance.now());
  await until(()=>command()==='3 claim body i-77-1');
  assert.equal(view(other).outcome.accepted,false);
  const previousOutcome=view(p).outcome;
  reply('3 item bandage 1');
  await sleep(120);
  assert.deepEqual(view(p).outcome,previousOutcome);
  assert.deepEqual(sim.collect('alpha'),[]);
  reply('3 item bandage 1 0.9 0');
  let result;
  await until(()=>(result=sim.collect('alpha')).length);
  assert.deepEqual(result,[{seq:3,section:'bandage',count:1,condition:0.9,ammo:0}]);
  assert.equal(view(p).outcome.accepted,true);
  assert.deepEqual(view(other).rows,[]);
  assert.deepEqual(view(p).rows,[]);
  sim.loot(other,claim,performance.now());
  await sleep(160);
  assert.deepEqual(sim.collect('alpha'),[]);
  assert.deepEqual(sim.collect('bravo'),[]);
  assert.equal(command(),'3 claim body i-77-1');
});

test('a busy database keeps a disconnected claimant’s confirmed item until the original receipt commits', {
  timeout: 12000,
}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-transfer-'));
  const path = join(directory, 'world.sqlite');
  const db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  const sim = connectSimulation(directory);
  t.after(() => {
    sim.close();
    other.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE characters (character_id TEXT PRIMARY KEY)');
  const original = randomUUID(), replacement = randomUUID();
  const character = db.prepare('INSERT INTO characters VALUES (?)');
  character.run(original);
  character.run(replacement);
  const loot = openLoot(db);
  const attempts = [];
  const recordLoot = (grant) => {
    attempts.push(grant);
    return loot.enqueue(original, grant);
  };
  async function until(label, done) {
    for (let i = 0; i < 285; i++) {
      if (done()) return;
      await sleep(20);
    }
    assert.fail('Timed out waiting for ' + label);
  }
  const command = () => {
    try { return readFileSync(join(directory, 'commands.txt'), 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
  };
  const reply = (line) => writeFileSync(join(directory, 'results.txt'), line + '\n');
  writeFileSync(join(directory, 'population-out.txt'), '1\nn body 0 0 2 0 0 s stalker actors/model -\nEND\n');
  await until('worker population', () => sim.ready());
  sim.loot(p, { id: 'body', type: 'loot', seq: 1 }, performance.now());
  await until('inspection command', () => command() === '1 inspect body -\n');
  reply('1 list i-77-1,bandage,1,0.9,0');
  await until('the authorized loot list', () => sim.inspectState(p, performance.now(), false)?.rows?.length);
  sim.loot(p, { id: 'body', type: 'claim', seq: 2, token: 'i-77-1' }, performance.now(), undefined, recordLoot);
  await until('native claim command', () => command() === '2 claim body i-77-1\n');

  other.exec('BEGIN IMMEDIATE');
  sim.leave(p.id);
  const reconnected = { ...p };
  sim.inspectState(reconnected, performance.now(), false);
  reply('2 item bandage 1 0.9 0');
  // The previous policy dropped the receipt on the sixth write failure.
  await until('a receipt retry beyond the previous limit', () => attempts.length >= 7);
  assert.deepEqual(loot.pending(original), []);
  assert.deepEqual(loot.pending(replacement), []);
  assert.equal(command(), '2 claim body i-77-1\n');
  other.exec('ROLLBACK');

  await until('the receipt for the original character', () => loot.pending(original).length);
  const [grant] = attempts;
  assert.ok(attempts.every((attempt) => attempt === grant));
  assert.deepEqual(loot.pending(original), [grant]);
  assert.deepEqual(loot.pending(replacement), []);
  assert.equal(sim.inspectState(reconnected, performance.now(), false), undefined);
  assert.deepEqual(sim.collect(p.id), []);
  assert.equal(command(), '2 claim body i-77-1\n');
});
