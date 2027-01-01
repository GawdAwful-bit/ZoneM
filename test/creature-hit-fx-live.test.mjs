import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createCreatureHitFxProof, observeCreatureHitFxMotion, observeCreatureHitFxWorker,
  parseCreatureHitFxReceipts, readCreatureHitFxCommand, readCreatureHitFxReceipts,
  supportedCreatureHitFx, validateCreatureHitFxOptions, creatureHitFxFile, observeCreatureShot,
} from '../harness/creature-hit-fx-live.mjs';

test('relocation resets the PM action baseline and ignores other events', () => {
  const shot = seq => ({type:'shot',id:'wpn_pm',seq});
  const fire = (...actions) => ({type:'native',actions});
  const old = observeCreatureShot(undefined,fire(shot(2),shot(1)));
  assert.equal(old,2);
  const baseline = observeCreatureShot(old,{type:'welcome'});
  assert.equal(baseline,0);
  assert.equal(observeCreatureShot(baseline,fire({...shot(1),id:'wpn_ak74'})),0);
  assert.equal(observeCreatureShot(baseline,fire(shot(1))),1);
  assert.equal(observeCreatureShot(1,{type:'scene',ack:3}),1);
});

const model = 'monsters\\tushkano\\tushkano_big';
const creature = { id:'e11_native', model, hp:1, attack:4, impact:9, x:0, y:0, z:0 };
const wounded = { ...creature, hp:0.75, impact:10, impactSide:'left' };
const host = (sequence, row = wounded) => ({sequence,row});
const receipt = { id:creature.id, model, impact:10, side:'left', at:1420 };
const peers = (sample, extra = {}) => [2,3].map((session,i) => ({
  session, sample, scene:wounded, rendered:wounded, receipt:{...receipt,at:receipt.at+i*90}, ...extra,
}));
const proof = () => createCreatureHitFxProof({before:host(5,creature),model,sessions:[2,3]});

test('options isolate the private supported-family mutant trial', () => {
  const options = {alpha:'a',bravo:'b',server:'server',worker:'worker',background:true,native:true,
    'creature-hit-fx':true,family:'tushkano',mutant:true,reactions:false};
  validateCreatureHitFxOptions(options);
  for (const [family,asset] of [['zombie','zombie_3'],['pseudodog','pseudodog_grey']]) {
    validateCreatureHitFxOptions({...options,family});
    assert.ok(supportedCreatureHitFx('monsters/'+family+'/'+asset,family));
    assert.equal(supportedCreatureHitFx('monsters/'+family+'/unknown',family),undefined);
  }
  validateCreatureHitFxOptions({...options, family:'snork',mutant:false,geometry:'geometry'});
  for (const incompatible of [{family:'dog'}, {family:undefined}, {worker:undefined},
    {native:false}, {background:false}, {reactions:true}, {internet:true}, {'shot-evaluation':true}]) {
    assert.throws(() => validateCreatureHitFxOptions({...options,...incompatible}), /Use --creature-hit-fx/);
  }
  assert.equal(supportedCreatureHitFx('monsters/Tushkano/tushkano_big.ogf','tushkano'),model);
  assert.equal(supportedCreatureHitFx(model,'snork'),undefined);
  assert.equal(supportedCreatureHitFx('monsters\\tushkano\\custom','tushkano'),undefined);
});

test('only complete stock receipts and matching worker hit results are read from disposable mailboxes', t => {
  const dir = mkdtempSync(join(tmpdir(),'zonem-hit-fx-live-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const publish = (file, text) => writeFileSync(join(dir,file),text);
  const line = [receipt.id, receipt.impact, receipt.side, receipt.at, model].join(' ');
  assert.equal(readCreatureHitFxReceipts(dir),undefined);
  assert.equal(parseCreatureHitFxReceipts(line+'\nEN'),undefined);
  assert.equal(parseCreatureHitFxReceipts('\nEND\n').size,0);
  for (const invalid of [line+'\n'+line, line.replace('left','guess'), line.replace('1420','-1'), line+' key']) {
    assert.throws(() => parseCreatureHitFxReceipts(invalid+'\nEND\n'), /Invalid native/);
  }
  publish(creatureHitFxFile,line+'\nEND\n');
  assert.deepEqual(readCreatureHitFxReceipts(dir).get(creature.id),receipt);

  publish('commands.txt','12 hit '+creature.id+' wpn_pm 0 0 1\n');
  publish('results.txt','11 hit\n12 none\n');
  assert.deepEqual(readCreatureHitFxCommand(dir),{sequence:12,target:creature.id,applied:false});
  publish('results.txt','12 hit');
  assert.equal(readCreatureHitFxCommand(dir).applied,false);
  publish('results.txt','11 hit\n12 hit\n');
  assert.deepEqual(readCreatureHitFxCommand(dir),{sequence:12,target:creature.id,applied:true});

  const read = observeCreatureHitFxWorker(dir,creature.id);
  const row = 'n '+creature.id+' 0 0 0 0 0.75 m tushkano_normal '+model+' - 10:4 hit=10:left';
  publish('population-out.txt','6\n'+row+'\nEN');
  assert.equal(read(),undefined);
  publish('population-out.txt','6\n'+row+'\nEND\n');
  const {row: native,sequence} = read();
  assert.deepEqual([sequence,native.id,native.impact,native.impactSide,native.attack],[6,creature.id,10,'left',4]);
  assert.equal(read(),undefined);
  publish('population-out.txt','5\n'+row+'\nEND\n');
  assert.equal(read(),undefined);
});

test('playback requires two living replicas and three advancing samples of one native receipt', () => {
  const verify = proof();
  assert.equal(verify(host(5,creature),peers(10)),undefined);
  assert.equal(verify(host(6),peers(11)),undefined);
  assert.equal(verify(host(7),peers(11)),undefined);
  assert.equal(verify(host(7),peers(12)),undefined);
  assert.equal(verify(host(7),peers(13)),undefined);
  const stale = peers(14);
  stale[1].scene = {...wounded, impactSide:'right'};
  assert.equal(verify(host(8),stale),undefined);
  const result = verify(host(8),peers(15));
  assert.equal(result.hit.impact,10);
  assert.equal(result.hit.side,'left');
  assert.deepEqual(result.observers.map(x => [x.receipt.at,x.samples]),[[1420,5],[1510,4]]);
});

test('stale sessions, mismatches, replays and lethal or multiple impacts cannot qualify', () => {
  for (const [client, message] of [
    [{session:1},/session changed/],
    [{receipt:{...receipt,at:3000}},/replayed/],
    [{receipt:{...receipt,side:'front'}},/disagrees/],
  ]) {
    const verify = proof();
    verify(host(6),peers(10));
    const next = peers(11);
    Object.assign(next[0],client);
    assert.throws(() => verify(host(7),next),message);
  }
  assert.throws(() => proof()(host(6,{...wounded,hp:0}),peers(10)),/died/);
  assert.throws(() => proof()(host(6,{...wounded,impact:11}),peers(10)),/Multiple/);
  assert.equal(proof()(host(6,{...wounded,hp:1}),peers(10)),undefined);
  assert.equal(proof()(host(6,{...wounded,impactSide:undefined}),peers(10)),undefined);
});

test('attack and measured motion follow the selected stock creature on both clients', () => {
  const observe = observeCreatureHitFxMotion(creature.id,creature.attack);
  const walked = {...creature,x:2.5,attack:5};
  assert.deepEqual(observe(creature,[creature,creature]),{motion:undefined,attack:undefined});
  assert.deepEqual(observe(walked,[walked,{...walked,id:'other'}]),{motion:undefined,attack:undefined});
  assert.equal(observe(walked,[walked,{...walked,x:1.2}]).motion,undefined);
  const actual = observe(walked,[walked,walked]);
  assert.equal(actual.attack,5);
  assert.equal(actual.motion.first.worker.x,0);
  assert.equal(actual.motion.last.worker.x,2.5);
});
