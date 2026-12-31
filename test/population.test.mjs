import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPopulation } from '../src/population.mjs';

const cordon = { level: 'l01_escape', x: 0, y: 0, z: 0 };
const stalker = {
  id: 'stalker-1', x: 10, y: 0, z: 0, yaw: 0.25, hp: 1, kind: 's',
  section: 'esc_stalker', model: 'actors\\stalker_neutral\\stalker_neutral_1', target: '-',
};
const mutant = {
  ...stalker, id: 'dog-1', x: -5, hp: 0.55, kind: 'm',
  section: 'dog_normal', model: 'monsters\\dog\\dog.ogf', target: 'stalker-1',
};
const row = ({ id, x, y, z, yaw, hp, kind, section, model, target }) =>
  `n ${id} ${x} ${y} ${z} ${yaw} ${hp} ${kind} ${section} ${model} ${target}`;
const frame = (seq, ...rows) => [seq, ...rows.map(row), 'END', ''].join('\n');

test('late Cordon viewers see the current host snapshot and get returns its exact row', () => {
  const pop = createPopulation();
  assert.equal(pop.ready(100), false);
  assert.deepEqual(pop.view(cordon, 100), []);
  assert.equal(pop.get(stalker.id, 100), undefined);
  assert.equal(pop.ingest(frame(0, mutant, stalker), 200), true);
  assert.equal(pop.ready(201), true);
  assert.deepEqual(pop.view(cordon, 500), [mutant, stalker]);
  assert.deepEqual(pop.get(mutant.id, 500), mutant);
  assert.equal(pop.get('missing', 500), undefined);
  assert.deepEqual(pop.view({ ...cordon, level: 'l02_garbage' }, 500), []);
  assert.deepEqual(pop.view({ ...cordon, x: Infinity }, 500), []);
  assert.throws(() => { pop.get(stalker.id, 500).hp = 0; }, TypeError);
});

test('a complete snapshot replaces rows, publishes a lethal observation, and removes departures', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(10, stalker, mutant), 100), true);
  const corpse = { ...stalker, hp: 0, x: 8 };
  assert.equal(pop.ingest(frame(11, corpse), 110), true);
  assert.equal(pop.get(mutant.id, 110), undefined);
  assert.deepEqual(pop.view(cordon, 110), [corpse]);
  assert.equal(pop.ingest(frame(12), 120), true);
  assert.equal(pop.ready(120), true);
  assert.deepEqual(pop.view(cordon, 120), []);
  assert.equal(pop.get(stalker.id, 120), undefined);
});

test('invalid or partial snapshots leave rows, sequence and expiry unchanged', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(1, stalker), 100), true);
  for (const invalid of [
    frame(2, stalker).slice(0, -1),
    frame(2, stalker).replaceAll('\n', '\r\n'),
    frame(2, stalker) + 'extra\n',
    frame(2, stalker, stalker),
    frame(2, stalker, { ...mutant, kind: 'x' }),
    frame(2, stalker, { ...mutant, hp: 1.01 }),
    frame(2, stalker, { ...mutant, yaw: 4 }),
    frame(2, stalker, { ...mutant, x: Infinity }),
    frame(2, stalker, { ...mutant, x: '0x10' }),
    frame(2, stalker, { ...mutant, target: 'untracked' }),
    frame(2, stalker, { ...mutant, target: mutant.id }),
    frame(2, stalker, { ...mutant, section: 'a'.repeat(97) }),
    frame(9007199254740992, stalker),
  ]) {
    assert.equal(pop.ingest(invalid, 1000), false, invalid);
    assert.deepEqual(pop.view(cordon, 1000), [stalker]);
  }
  assert.equal(pop.ready(5100), false);
  assert.equal(pop.ingest(frame(2, stalker, mutant), 5100), true);
  assert.equal(pop.ready(5100), true);
});

test('model paths are ASCII relative visuals with only an optional OGF extension', () => {
  const pop = createPopulation();
  for (const model of [
    'actors\\..\\x', 'actors/../x.ogf', '../x', './actors/x', 'C:\\actors\\x', '/actors/x',
    '\\\\host\\x', 'actors\\', 'actors//x', 'actors/x.dds', 'actors/x.ogf.exe', 'actors/stälker',
    'actors/x%2f..', 'actors/x\u0000', 'actors/x\r', 'actors/x\v', 'x'.repeat(257),
  ]) {
    assert.equal(pop.ingest(frame(1, { ...stalker, model }), 1), false, model);
  }
  for (const [seq, model] of ['actor_model', 'actors/model.OGF', 'monsters\\dog\\dog.ogf'].entries()) {
    assert.equal(pop.ingest(frame(seq, { ...stalker, model }), 2 + seq), true);
    assert.equal(pop.get(stalker.id, 2 + seq).model, model);
  }
});

test('duplicate sequences cannot refresh the lease and older files cannot reappear after expiry', () => {
  const pop = createPopulation();
  assert.equal(pop.ingest(frame(12, stalker), 100), true);
  assert.equal(pop.ready(99), false);
  assert.equal(pop.ingest(frame(13), 99), false);
  assert.equal(pop.ingest(frame(12), 5099), false);
  assert.equal(pop.ready(5099), true);
  assert.deepEqual(pop.get(stalker.id, 5099), stalker);
  assert.equal(pop.ready(5100), false);
  assert.deepEqual(pop.view(cordon, 5100), []);
  assert.equal(pop.get(stalker.id, 5100), undefined);
  assert.equal(pop.ingest(frame(11, stalker), 6000), false);
  assert.equal(pop.ingest(frame(12, stalker), 6000), false);
  assert.equal(pop.ready(6000), false);
  assert.equal(pop.ingest(frame(13), 6000), true);
  assert.equal(pop.ready(6000), true);
});

test('interest is the nearest 112 within 120 metres in 3D, ordered by distance and then ID', () => {
  const pop = createPopulation();
  const origin = { ...cordon, x: -0.5, z: -0.5 };
  const boundary = { ...stalker, id: 'boundary', x: -120.5, z: -0.5 };
  const above = { ...boundary, id: 'above', y: 1 };
  const outside = { ...boundary, id: 'outside', x: -120.5001 };
  assert.equal(pop.ingest(frame(1, outside, above, boundary), 0), true);
  assert.deepEqual(pop.view(origin, 0), [boundary]);

  const crowd = Array.from({ length: 130 }, (_, i) => ({ ...stalker,
    id: `stalker-${String(i).padStart(3, '0')}`, x: i < 3 ? -2 : i - 3, z: -0.5,
  }));
  assert.equal(pop.ingest(frame(2, ...crowd.toReversed()), 1), true);
  const nearest = pop.view(origin, 1);
  assert.equal(nearest.length, 112);
  assert.deepEqual(nearest.slice(0, 5), [crowd[3], crowd[0], crowd[1], crowd[2], crowd[4]]);
  assert.deepEqual(nearest.at(-1), crowd[111]);
});

test('accepts 2048 entities and rejects a larger population without replacing it', () => {
  const pop = createPopulation();
  const rows = Array.from({ length: 2048 }, (_, index) => ({ ...stalker, id: `npc-${index}`, x: index }));
  assert.equal(pop.ingest(frame(1, ...rows), 0), true);
  assert.deepEqual(pop.get('npc-2047', 0), rows.at(-1));
  assert.equal(pop.ingest(frame(2, ...rows, { ...stalker, id: 'extra' }), 1), false);
  assert.equal(pop.get('extra', 1), undefined);
  assert.deepEqual(pop.get('npc-2047', 1), rows.at(-1));
});

test('native hit serials survive repeated frames and malformed event fields never renew a snapshot',()=>{
  const pop=createPopulation();
  const sample=(seq,event)=>frame(seq,stalker).replace(' -\nEND',' - '+event+'\nEND');
  assert.ok(pop.ingest(sample(1,7),0));
  assert.equal(pop.get(stalker.id,0).impact,7);
  for (const field of ['-1','0','x','7.2','5 6','12345678901'])
    assert.equal(pop.ingest(sample(2,field),10),false);
  assert.ok(pop.ingest(sample(2,7),20));
  assert.equal(pop.get(stalker.id,20).impact,7);
  assert.ok(pop.ingest(sample(3,'7:9'),30));
  assert.equal(pop.get(stalker.id,30).impact,7);
  assert.equal(pop.get(stalker.id,30).attack,9);
  assert.ok(!pop.ingest(sample(4,'7:0'),40));
});

test('armed host samples carry stock weapons and independent shot and wound counters',()=>{
  const pop=createPopulation();
  const sample=(unit,events)=>['1',row(unit)+' '+events,'END',''].join('\n');
  for(const entry of ['0:0:wpn_pm','3:4:wpn_bm16','0:6:wpn_ak74']) {
    const state=createPopulation();
    state.ingest(sample(stalker,entry),0);
    const result=state.get(stalker.id,0);
    assert.deepEqual([result.impact??0,result.attack??0,result.held].join(':'),entry);
  }
  for(const [unit,events] of [[mutant,'0:2:wpn_pm'],[stalker,'0:0:bad'],[{...stalker,hp:0},'1:1:wpn_pm']]){
    pop.ingest(sample(unit,events),0);
    assert.equal(pop.get(unit.id,0),undefined);
  }
});
