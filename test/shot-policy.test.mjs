import assert from 'node:assert/strict';
import test from 'node:test';
import { createShotPolicy } from '../src/shot-policy.mjs';

const player = { id: 'alpha', level: 'l01_escape', x: -220, y: -20, z: -168, yaw: 0 };
const ray = [-220, -18.55, -168, 0, 0, 1];
const shot = (seq, count, fields = {}) => ({ type: 'shot', id: 'wpn_pm', seq, count, ray, ...fields });
const frame = (seq, loaded, actions = [], reserve = 32, weapon = 'wpn_pm') => ({
  seq, inventory: { weapon, loaded, reserve, hp: 1 }, actions,
});
const accepted = (result) => result.map(({ action }) => action.seq);

test('unchanged ammunition never dispatches PM shots, including new intent IDs', () => {
  const policy = createShotPolicy();
  assert.deepEqual(policy.update(player, frame(1, 8, [shot(1, 8)]), 0), []);
  assert.deepEqual(policy.update(player, frame(2, 8, [shot(2, 8), shot(3, 7)]), 250), []);
  assert.deepEqual(policy.update(player, frame(3, 8, [shot(4, 8), shot(5, 7)]), 500), []);
  assert.deepEqual(accepted(policy.update(player, frame(4, 7), 750)), [1]);
  assert.deepEqual(policy.update(player, frame(5, 7, [shot(6, 8), shot(7, 7)]), 1000), []);
});

test('observed ammunition decrease can precede or follow either native count convention', () => {
  for (const count of [8, 7]) {
    for (const intentFirst of [true, false]) {
      const policy = createShotPolicy();
      policy.update(player, frame(1, 8), 0);
      assert.deepEqual(policy.update(player, frame(2, intentFirst ? 8 : 7, intentFirst ? [shot(1, count)] : []), 200), []);
      const dispatched = policy.update(player, frame(3, 7, intentFirst ? [] : [shot(1, count)]), 400);
      assert.deepEqual(accepted(dispatched), [1]);
      assert.equal(dispatched[0].receivedAt, intentFirst ? 200 : 400);
      assert.deepEqual(policy.update(player, frame(4, 7, [shot(1, count), shot(2, count)]), 500), []);
    }
  }
});

test('a batched decrement is used once per round and cannot satisfy repeated callback counts', () => {
  const policy = createShotPolicy();
  policy.update(player, frame(1, 8), 0);
  assert.deepEqual(accepted(policy.update(player, frame(2, 5, [shot(1, 7), shot(2, 7), shot(3, 6), shot(4, 5)]), 250)),
    [1, 3, 4]);
  assert.deepEqual(policy.update(player, frame(3, 5, [shot(5, 8), shot(6, 6), shot(7, 5)]), 500), []);
  for (const lastCount of [1, 0]) {
    const lastRound = createShotPolicy();
    lastRound.update(player, frame(1, 1), 0);
    assert.deepEqual(accepted(lastRound.update(player, frame(2, 0, [shot(1, lastCount), shot(2, lastCount)]), 250)), [1]);
    assert.deepEqual(lastRound.update(player, frame(3, 0, [shot(3, 0)]), 500), []);
  }
});

test('a confirmed FMJ reload allows a callback count again only after fresh consumption', () => {
  const policy = createShotPolicy();
  policy.update(player, frame(1, 8), 0);
  assert.deepEqual(accepted(policy.update(player, frame(2, 7, [shot(1, 8)]), 100)), [1]);
  assert.deepEqual(policy.update(player, frame(3, 8, [shot(2, 8)], 31), 200), []);
  assert.deepEqual(policy.update(player, frame(4, 8, [shot(3, 8)], 31), 300), []);
  assert.deepEqual(accepted(policy.update(player, frame(5, 7, [], 31), 400)), [2]);
});

test('an unbacked refill cannot mint shots, while delayed FMJ reserve confirmation can restore tracking', () => {
  const policy = createShotPolicy({ windowMs: 500 });
  policy.update(player, frame(1, 7), 0);
  assert.deepEqual(policy.update(player, frame(2, 8, [shot(1, 8)]), 100), []);
  assert.deepEqual(policy.update(player, frame(3, 7, [shot(2, 8)]), 200), []);
  assert.deepEqual(policy.update(player, frame(4, 8), 300), []);
  assert.deepEqual(policy.update(player, frame(5, 8, [], 31), 400), []);
  assert.deepEqual(accepted(policy.update(player, frame(6, 7, [shot(3, 8)], 31), 450)), [3]);
});

test('unloading and mixed changes do not create shot evidence, and reserve-only changes preserve deduplication', () => {
  const policy = createShotPolicy();
  policy.update(player, frame(1, 8), 0);
  assert.deepEqual(accepted(policy.update(player, frame(2, 7, [shot(1, 8)]), 100)), [1]);
  assert.deepEqual(policy.update(player, frame(3, 7, [shot(2, 8)], 38), 200), []);
  assert.deepEqual(policy.update(player, frame(4, 6, [shot(3, 7)], 39), 300), []);
  assert.deepEqual(policy.update(player, frame(5, 5, [shot(4, 6)], 33), 400), []);
  assert.deepEqual(accepted(policy.update(player, frame(6, 4, [shot(5, 5)], 33), 500)), [5]);
});

test('intent and evidence windows expire independently between otherwise fresh inventory frames', () => {
  const policy = createShotPolicy({ windowMs: 100 });
  policy.update(player, frame(1, 8, [shot(1, 8)]), 0);
  policy.update(player, frame(2, 8), 90);
  assert.deepEqual(policy.update(player, frame(3, 7), 101), []);
  policy.update(player, frame(4, 7), 190);
  assert.deepEqual(policy.update(player, frame(5, 7, [shot(2, 8)]), 202), []);
  assert.deepEqual(accepted(policy.update(player, frame(6, 6, [shot(3, 7)]), 210)), [3]);
});

test('stale samples, invalid ranges, wrong owners and replayed IDs do not supply credits', () => {
  const policy = createShotPolicy();
  policy.update(player, frame(10, 8), 100);
  assert.deepEqual(policy.update(player, frame(10, 7, [shot(1, 8)]), 101), []);
  assert.deepEqual(policy.update(player, frame(9, 7, [shot(1, 8)]), 102), []);
  assert.deepEqual(policy.update(player, frame(11, 7, [shot(1, 8)]), 99), []);
  assert.deepEqual(policy.update({ ...player, id: 'bravo' }, frame(11, 7, [shot(1, 8)]), 103), []);
  assert.deepEqual(policy.update(player, frame(11, 9, [shot(1, 8)]), 104), []);
  assert.deepEqual(policy.update(player, frame(11, 8, Array(7).fill(shot(1, 8))), 105), []);
  assert.deepEqual(accepted(policy.update(player, frame(11, 7, [shot(1, 8)]), 106)), [1]);
  policy.reset();
  assert.deepEqual(policy.update(player, frame(12, 7), 107), []);
  assert.deepEqual(policy.update(player, frame(13, 6, [shot(1, 7)]), 108), []);
});

test('switching weapons, zones and connections starts without old evidence', () => {
  const policy = createShotPolicy();
  policy.update(player, frame(1, 8), 0);
  policy.update(player, frame(2, 7), 200);
  assert.deepEqual(policy.update(player, frame(3, 12, [shot(1, 8)], 32, 'wpn_ak74'), 300), []);
  assert.deepEqual(policy.update(player, frame(4, 7, [shot(2, 8)]), 400), []);
  const otherZone = { ...player, level: 'l02_garbage' };
  assert.deepEqual(policy.update(otherZone, frame(5, 6, [shot(3, 7)]), 450), []);
  assert.deepEqual(accepted(policy.update(otherZone, frame(6, 5, [shot(4, 6)]), 500)), [4]);

  const reconnected = createShotPolicy();
  assert.deepEqual(reconnected.update(player, frame(1, 7, [shot(1, 8)]), 600), []);
  assert.deepEqual(accepted(reconnected.update(player, frame(2, 6, [shot(2, 7)]), 650)), [2]);
});

test('deferred dispatch keeps the original authoritative pose and bounded ray values', () => {
  const policy = createShotPolicy();
  const pose = { ...player };
  const requestedRay = [...ray];
  policy.update(pose, frame(1, 8, [shot(1, 8, { ray: requestedRay, foreignAmmo: 999 })]), 100);
  requestedRay[0] = 1000;
  pose.x = 1000;
  const [dispatch] = policy.update(pose, frame(2, 7), 350);
  assert.deepEqual(dispatch, { pose: player, action: shot(1, 8), receivedAt: 100 });
});

test('gaps and unbacked increases cannot reset a used count in the same magazine', () => {
  const policy = createShotPolicy({ windowMs: 100 });
  policy.update(player, frame(1, 8), 0);
  assert.deepEqual(accepted(policy.update(player, frame(2, 7, [shot(1, 7)]), 25)), [1]);
  assert.deepEqual(policy.update(player, frame(3, 7), 150), []);
  assert.deepEqual(policy.update(player, frame(4, 8), 175), []);
  assert.deepEqual(policy.update(player, frame(5, 7), 200), []);
  assert.deepEqual(policy.update(player, frame(6, 6, [shot(2, 7)]), 225), []);
  assert.deepEqual(accepted(policy.update(player, frame(7, 6, [shot(3, 6)]), 250)), [3]);
});

test('server-disabled frames discard delayed shots while retaining replay watermarks', () => {
  const policy = createShotPolicy();
  assert.deepEqual(policy.update(player, frame(1, 8, [shot(1, 8)]), 100), []);
  assert.deepEqual(policy.update(player, frame(2, 7, [shot(2, 7)]), 200, false), []);
  assert.deepEqual(policy.update(player, frame(3, 7), 300), []);
  assert.deepEqual(policy.update(player, frame(4, 6, [shot(1, 8), shot(2, 7)]), 400), []);
  assert.deepEqual(accepted(policy.update(player, frame(5, 6, [shot(3, 6)]), 500)), [3]);
});
