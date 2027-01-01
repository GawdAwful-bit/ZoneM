import test from 'node:test';
import assert from 'node:assert/strict';
import { readCycles } from '../harness/mutant-cycles.mjs';

function number(n) {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(n);
  return data;
}
function chunk(id, ...data) {
  const body = Buffer.concat(data);
  return Buffer.concat([number(id), number(body.length), body]);
}
const index = chunk(14, chunk(0, number(2)), chunk(1, Buffer.from('Stand_Idle_0\0junk')), chunk(2, Buffer.from('death_init\0')));
const ref = Buffer.from('monsters\\dog_animation\0');

test('reads embedded and both generations of single-library motion indices', () => {
  for (const data of [index, chunk(19, ref), chunk(24, number(1),ref)]) {
    const result = readCycles(data, file => {
      assert.equal(file,'dog_animation.omf');
      return index;
    });
    assert.deepEqual([...result],['stand_idle_0','death_init']);
  }
});

test('rejects truncated, conflicting and unsupported motion references', () => {
  for (const data of [index.subarray(0,-1),chunk(14,chunk(0,number(1))),
    chunk(19,Buffer.from('monsters\\..\\outside\0')),chunk(24,number(2),ref),
    Buffer.concat([index,index]),Buffer.concat([chunk(19,ref),index])]) {
    let opened = false;
    assert.throws(() => readCycles(data, () => {opened=true;return index;}));
    assert.equal(opened, false);
  }
});
