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
import { openReceiptJournal } from '../src/receipt-journal.mjs';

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

function journalFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-sim-journal-'));
  const journal = openReceiptJournal(join(dir, 'journal.sqlite'), { worldId: '1'.repeat(32) });
  const worker = { level: p.level, epoch: '3'.padStart(29, '0') };
  const write = (name, line) => writeFileSync(join(dir, name), line + '\n');
  const command = () => {
    try { return readFileSync(join(dir, 'commands.txt'), 'utf8').trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  let seq = 0, sim;
  const populate = () => write('population-out.txt', `${++seq}\nn body 0 0 2 0 0 s stalker actors/model -\nEND`);
  const connect = (receiptJournal = journal, workerEpoch = worker.epoch) => {
    sim = connectSimulation(dir, p.level, { receiptJournal, workerEpoch });
    return sim;
  };
  t.after(() => {
    sim?.close();
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });
  write('worker-epoch.txt', worker.epoch);
  return { connect, journal, worker, command, populate, write };
}

async function untilJournal(label, condition, timeout = 3000) {
  const deadline = performance.now() + timeout;
  do {
    if (condition()) return;
    await sleep(20);
  } while (performance.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

test('journaled claim fences the mailbox through ambiguous replies and timeout, then retries original credit', {
  timeout: 14000,
}, async (t) => {
  const { connect, journal, worker, command, populate, write } = journalFixture(t);
  let reservations = 0, replyFailures = 0, allowReserve = false, allowRecord = false, allowCredit = false;
  const sim = connect({ ...journal,
    reserve(intent) {
      reservations++;
      if (!allowReserve) throw Error('test journal busy at reserve');
      return journal.reserve(intent);
    },
    recordReply(worker, result) {
      if (!allowRecord) { replyFailures++; throw Error('test journal busy at reply'); }
      return journal.recordReply(worker, result);
    },
  });
  const original = randomUUID();
  const other = { ...p, id: 'bravo' };
  const inspect = { id: 'body', type: 'loot', seq: 1 };
  const claim = { ...inspect, type: 'claim', token: 'i-77-1', seq: 2 };
  const credits = [];
  const recordLoot = Object.assign((grant) => {
    credits.push(grant);
    return allowCredit ? 'queued' : undefined;
  }, { characterId: original });

  populate();
  await untilJournal('worker population', () => sim.ready());
  sim.loot(p, inspect, performance.now());
  await untilJournal('first inspect', () => command() === '1 inspect body -');
  write('results.txt', '1 list i-77-1,ammo_9x18_fmj,1,1,7');
  await untilJournal('authorized list', () => sim.inspectState(p, performance.now(), false)?.rows?.length);
  sim.loot(p, claim, performance.now(), undefined, () => assert.fail('claim lacks a trusted character'));
  assert.equal(sim.inspectState(p, performance.now(), false).outcome.accepted, false);
  sim.loot(p, { ...claim, seq: 3 }, performance.now(), undefined, recordLoot);
  await untilJournal('reservation failure', () => reservations > 0);
  assert.equal(command(), '1 inspect body -');
  assert.deepEqual(journal.list(), []);
  allowReserve = true;
  await untilJournal('journaled claim dispatch', () => command()?.includes(' claim '));
  const [saved] = journal.list();
  const claimCommand = command();
  assert.equal(saved.characterId, original);
  assert.equal(saved.confirmed, false);
  assert.equal(claimCommand, `${saved.sequence} claim body i-77-1 receipt-v1 ${worker.epoch}`);
  write('results.txt', `${saved.sequence} error`);
  sim.leave(p.id);
  await sleep(5150);

  populate();
  await untilJournal('refreshed population', () => sim.ready());
  sim.loot(other, inspect, performance.now());
  await sleep(100);
  assert.equal(command(), claimCommand);
  assert.deepEqual(credits, []);
  write('results.txt', `${saved.sequence} none`);
  await sleep(100);
  assert.equal(command(), claimCommand);
  write('results.txt', `${saved.sequence} item ammo_9x18_fmj 1 1 7`);
  await sleep(180);
  assert.equal(replyFailures, 0);
  assert.equal(command(), claimCommand);
  assert.equal(journal.list()[0].confirmed, false);
  write('results.txt', `${saved.sequence} attempt-v1 ${worker.epoch} body i-77-1\n${saved.sequence} item ammo_9x18_fmj 1 1 7`);
  await untilJournal('reply recording failure', () => replyFailures > 0);
  assert.equal(command(), claimCommand);
  assert.equal(journal.list()[0].confirmed, false);
  sim.leave(other.id);
  populate();
  await sleep(110);
  sim.loot(other, { ...inspect, seq: 2 }, performance.now());
  allowRecord = true;
  await untilJournal('durable reply and independent credit attempt', () => credits.length > 0);
  assert.deepEqual(journal.list(), [{ ...saved, confirmed: true }]);
  await untilJournal('worker mailbox released', () => command() === `${saved.sequence + 1} inspect body -`);
  write('results.txt', `${saved.sequence + 1} none`);
  allowCredit = true;
  await untilJournal('recorded credit applied', () => journal.list().length === 0);
  assert.ok(credits.length >= 2);
  for (const grant of credits) assert.deepEqual(grant, saved.grant);
  assert.deepEqual(sim.collect(p.id), []);
  assert.equal(sim.inspectState(other, performance.now(), false)?.outcome, undefined);
});

test('a bound native rejection retries journal settlement and releases the slot without credit', async (t) => {
  const { connect, journal, worker, command, populate, write } = journalFixture(t);
  let rejections = 0;
  const sim = connect({ ...journal,
    recordRejection(identity, receipt, text) {
      rejections++;
      const result = journal.recordRejection(identity, receipt, text);
      if (rejections === 1) throw Error('test interrupted after recording rejection');
      return result;
    },
  });
  const inspect = { id: 'body', type: 'loot', seq: 1 };
  const claim = { ...inspect, type: 'claim', token: 'i-77-1', seq: 2 };
  const credit = Object.assign(() => assert.fail('rejected claim credited'), { characterId: randomUUID() });
  populate();
  await untilJournal('worker population', () => sim.ready());
  sim.loot(p, inspect, performance.now());
  await untilJournal('inspection', () => command() === '1 inspect body -');
  write('results.txt', '1 list i-77-1,bandage,1,1,0');
  await untilJournal('authorized list', () => sim.inspectState(p, performance.now(), false)?.rows?.length);
  sim.loot(p, claim, performance.now(), undefined, credit);
  const inFlight = `2 claim body i-77-1 receipt-v1 ${worker.epoch}`;
  await untilJournal('native claim', () => command() === inFlight);
  for (const line of [
    `1 rejected-v1 ${worker.epoch} body i-77-1`,
    `2 rejected-v1 ${'9'.padStart(29, '0')} body i-77-1`,
    `2 rejected-v1 ${worker.epoch} body i-77-2`,
    `2 attempt-v1 ${worker.epoch} body i-77-1\n2 none`,
  ]) {
    write('results.txt', line);
    await sleep(100);
    assert.equal(command(), inFlight);
    assert.equal(journal.list().length, 1);
    assert.equal(rejections, 0);
  }
  const other = { ...p, id: 'bravo' };
  populate();
  await sleep(100);
  sim.loot(other, inspect, performance.now());
  write('results.txt', `2 rejected-v1 ${worker.epoch} body i-77-1`);
  await untilJournal('interrupted journal settlement', () => rejections === 1);
  assert.equal(command(), inFlight);
  await untilJournal('next inspection after rejection', () => command() === '3 inspect body -');
  assert.deepEqual(journal.list(), []);
  assert.equal(rejections, 2);
  const rejected = sim.inspectState(p, performance.now(), false);
  assert.equal(rejected.outcome.accepted, false);
  assert.deepEqual(rejected.rows, []);
});

test('same-epoch reattachment preserves an unresolved reply and fences the on-disk sequence', async (t) => {
  const { connect, journal, worker, command, populate, write } = journalFixture(t);
  const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
  const intent = { worker, characterId: randomUUID(), grant, sequence: 19, target: 'body', token: 'i-77-1' };
  journal.reserve(intent);
  const inFlight = `19 claim body i-77-1 receipt-v1 ${worker.epoch}`;
  write('commands.txt', inFlight);
  assert.throws(() => connect(journal, '5'.padStart(29, '0')), /epoch changed/);
  let sim = connect();
  const inspect = { id: 'body', type: 'loot', seq: 1 };
  populate();
  await untilJournal('worker population', () => sim.ready());
  sim.loot(p, inspect, performance.now());
  write('results.txt', '20 item bandage 1 1 0');
  await sleep(150);
  assert.equal(command(), inFlight);
  write('results.txt', `19 attempt-v1 ${worker.epoch} body i-77-1\n19 item bandage 1 1 0`);
  await untilJournal('retained claim confirmation', () => journal.list()[0].confirmed);
  await untilJournal('next inspection', () => command() === '20 inspect body -');
  sim.close();
  sim = connect();
  populate();
  await untilJournal('reattached population', () => sim.ready());
  sim.loot(p, inspect, performance.now());
  await untilJournal('on-disk inspection sequence fence', () => command() === '21 inspect body -');
  assert.deepEqual(journal.list(), [{ ...intent, confirmed: true }]);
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
