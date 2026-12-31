import test from 'node:test';
import assert from 'node:assert/strict';
import { createScene } from '../src/scene.mjs';
import { cordonSpawn } from '../src/world.mjs';

const a = { ...cordonSpawn(0), id: 'a' };
const b = { ...cordonSpawn(1), id: 'b' };
const message = (actions = [], reserve = 32, hp = 1, rows = []) => ({
  actions, rows, inventory: { weapon: 'wpn_pm', loaded: 7, reserve, hp },
});
const action = (seq, type, id, count = 0) => ({ seq, type, id, count });

test('native drops require an observed reserve decrease and one nearby claimant', () => {
  const scene = createScene();
  scene.update(a, message(), 0);
  scene.update(b, message(), 0);
  const drop = (seq) => ({ ...action(seq, 'drop', 'original', 16), position: a });
  assert.deepEqual(scene.update(a, message([drop(1)]), 10).drops, []);
  const placed = scene.update(a, message([drop(2)], 16), 20);
  assert.equal(placed.drops.length, 1);
  assert.equal(placed.drops[0].source, 'original');
  assert.equal(scene.update(a, message([drop(2), drop(3)], 16), 30).drops.length, 1);
  const { id } = placed.drops[0];
  const claim = (seq) => action(seq, 'take', id);
  const far = scene.update({ ...b, x: b.x - 6 }, message([claim(1)]), 40);
  assert.equal(far.drops[0].source, '-');
  assert.deepEqual(far.grants, []);
  assert.deepEqual(scene.update(b, message([claim(2)]), 50).grants, [{ id, count: 16 }]);
  assert.deepEqual(scene.update(b, message([claim(2)]), 60).grants, []);
  assert.deepEqual(scene.update(a, message([claim(4)], 16), 70).grants, []);
});

test('death, proximity revival, cooldown and local firing notifications stay per player', () => {
  const scene = createScene();
  const down = (seq) => action(seq, 'down', 'actor');
  const revive = (seq) => action(seq, 'revive', 'a');
  assert.equal(scene.update(a, message([down(1)]), 0).down, false);
  assert.ok(scene.update(a, message([down(2)], 32, 0.05), 100).down);
  const peer = scene.update({ ...b, x: b.x - 6 }, message([revive(1)]), 200);
  assert.equal(peer.peers[0].hp, 0);
  assert.ok(scene.down('a'));
  scene.update(b, message([revive(2), action(3, 'shot', 'wpn_pm', 8)]), 300);
  const alive = scene.update(a, message(), 400);
  assert.equal(alive.down, false);
  assert.equal(alive.revives, 1);
  assert.equal(alive.peers[0].shots, 1);
  scene.update(a, message([down(3)], 32, 0.05), 500);
  assert.ok(scene.update(a, message([action(4, 'revive', 'self')]), 600).down);
  assert.equal(scene.update(a, message([action(5, 'revive', 'self')]), 20500).down, false);
  scene.leave('b');
  assert.deepEqual(scene.update(a, message(), 20600).peers, []);
});

test('reconnecting a downed player keeps the original deadline, without replaying actions', () => {
  const scene = createScene();
  scene.update(a, message([action(8, 'down', 'actor')], 32, 0.05), 400);
  const deadline = scene.downUntil(a.id);
  scene.leave(a.id);
  scene.resumeDown(a.id, deadline);
  assert.ok(scene.down(a.id));
  scene.update(b, message([action(1, 'revive', a.id)]), 500);
  assert.ok(scene.update(a, message([action(1, 'revive', 'self')]), 600).down);
  assert.equal(scene.update(a, message([action(2, 'revive', 'self')]), 20400).down, false);
  assert.equal(scene.downUntil(a.id), undefined);
});

test('a second observer must report fresh damage near the shared NPC in the line of fire', () => {
  const scene = createScene();
  const npc = { ...a, x: a.x + 6, id: 'devushka', hp: 1 };
  scene.update(a, message([], 32, 1, [npc]), 100);
  const fire = (seq, hp, yaw = b.yaw, target = npc.id) =>
    scene.update({ ...b, yaw }, message([action(seq*2, 'shot', 'wpn_pm', 7), action(seq*2+1, 'hit', target)], 32, 1, [{ ...npc, hp }]), seq * 200);
  assert.equal(fire(1, 0.9).rows[0].hp, 1);
  assert.equal(fire(2, 0.8, a.yaw).rows[0].hp, 1);
  assert.equal(fire(3, 0.8).rows[0].hp, 1);
  assert.equal(fire(4, 0.75, b.yaw, 'another_npc').rows[0].hp, 1);
  assert.equal(fire(5, 0.7).rows[0].hp, 0.7);
  assert.equal(scene.update(a, message([], 32, 1, [npc]), 1100).rows[0].hp, 0.7);
});

test('a rejected or out-of-range drop never becomes a shared object', () => {
  const scene = createScene();
  scene.update(a, message(), 0);
  const place = { ...action(1, 'drop', 'box', 16), position: { ...a, x: a.x+5 } };
  assert.deepEqual(scene.update(a, message([place], 16), 200).drops, []);
  const accepted = scene.update(a, message([{ ...place, position: a, seq: 2 }], 16), 300);
  assert.equal(accepted.drops.length, 1);
  const far = { ...a, x: a.x+50 };
  assert.equal(scene.update(far, message([], 16), 400).drops[0].source, 'box');
  scene.leave(a.id);
  assert.deepEqual(scene.update(b, message(), 500).drops, []);
});
