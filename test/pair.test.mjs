import test from 'node:test';
import assert from 'node:assert/strict';
import { parseActor } from '../client/bridge.mjs';
import { readRender, matches } from '../harness/pair.mjs';

test('paired harness requires a fresh standing model, correct ID, yaw and position', () => {
  const actor = parseActor('ZM2 10 l01_escape -1 2 3 0 1 3.141593\n');
  const other = { id: 'bravo', actor: { ...actor, x: 1 } };
  const state = { ack: 9, players: [{ ...other.actor, id: 'bravo' }] };
  const visible = (row, seq = 10) =>
    matches({ actor, state, render: readRender('ZM2 ' + seq + '\n' + row + '\nEND\n') }, other);
  const row = 'bravo 1 2 3 -3.141592 1.52';
  assert.ok(visible(row));
  for (const bad of [
    'alpha 1 2 3 3.14 1.5',
    'bravo 1 2 3 3.14 0.15',
    'bravo 8 2 3 3.14 1.5',
    'bravo 1 2 3 0 1.5',
    row + '\n' + row,
  ])
    assert.ok(!visible(bad));
  assert.ok(!visible(row, 9));
  assert.equal(parseActor('ZM2 10 l01_escape -1 2 3 0 1 8\n'), undefined);
  assert.equal(readRender('ZM2 10\nbravo 1'), undefined);
  assert.throws(() => readRender('ERR bad asset\n'));
});
