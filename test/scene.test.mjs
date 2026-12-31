import test from 'node:test';
import assert from 'node:assert/strict';
import { createScene } from '../src/scene.mjs';
import { cordonSpawn } from '../src/world.mjs';

const a = { ...cordonSpawn(0), id: 'a' };
const b = { ...cordonSpawn(1), id: 'b' };
const message = (actions = [], reserve = 32, hp = 1, rows = []) => ({
  actions, rows, inventory: { weapon: 'wpn_pm', loaded: 7, reserve, hp },
});
const action = (seq, type, id, count = 0) => ({ seq, type, id, count, ...(type==='shot' && {ray:[a.x,a.y+1.4,a.z,0,0,1]}) });
function magazine(seq,loaded,actions=[]){
  const sample=message(actions);
  sample.seq=seq;
  sample.inventory.loaded=loaded;
  return sample;
}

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
  const peer = scene.update({ ...b, x: b.x - 6 }, magazine(1,8,[revive(1)]), 200);
  assert.equal(peer.peers[0].hp, 0);
  assert.ok(scene.down('a'));
  scene.update(b, magazine(2,7,[revive(2), action(3, 'shot', 'wpn_pm', 8)]), 300);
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

test('player reports cannot create or move a host NPC', () => {
  const npc = { ...a, id: 'test', hp: 1 };
  const scene = createScene(null, { view: () => [npc], collect: () => [] });
  assert.equal(scene.update(a, message([], 32, 1, [{ ...npc, hp: 0 }]), 0), undefined);
  assert.deepEqual(scene.update(b, message(), 1).rows, [npc]);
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

test('a shot or a corpse request is dispatched only once and only while standing', () => {
  const intents=[];
  const simulation={
    view:()=>[], collect:()=>[],
    shoot:(pose,act)=>intents.push([pose.id,act.type]),
    loot:(pose,act)=>intents.push([pose.id,act.type]),
  };
  const scene=createScene(null,simulation);
  const events=[action(1,'shot','wpn_pm',7),action(2,'loot','corpse')];
  scene.update(a,magazine(1,8),0);
  scene.update(a,magazine(2,7,events),10);
  scene.update(a,magazine(3,7,events),20);
  scene.update(a,message([action(3,'down','actor'),action(4,'shot','wpn_pm',6),action(5,'loot','corpse')],32,0.05),30);
  assert.deepEqual(intents,[['a','loot'],['a','shot']]);
});

test('overlapping coordinates on different maps never share drops, shots or revival', () => {
  const scene = createScene();
  const other = { ...a, id: 'b', level: 'l02_garbage' };
  scene.update(a, message(), 0);
  const placed = scene.update(a, message([
    { ...action(1, 'drop', 'box', 16), position: a },
    action(2, 'shot', 'wpn_pm', 7),
  ], 16), 10);
  const claim = action(1, 'take', placed.drops[0].id);
  const remote = scene.update(other, message([claim]), 20);
  assert.deepEqual(remote.peers, []);
  assert.deepEqual(remote.drops, []);
  assert.deepEqual(remote.grants, []);
  scene.update(a, message([action(3, 'down', 'actor')], 16, 0.05), 30);
  scene.update(other, message([action(2, 'revive', 'a')]), 40);
  assert.equal(scene.down('a'), true);
  const local = scene.update(b, message([action(3, 'revive', 'a'), { ...claim, seq: 4 }]), 50);
  assert.equal(scene.down('a'), false);
  assert.equal(local.grants[0].count, 16);
});

test('selected weapon models come only from supported equipment and clear on down',()=>{
  const scene=createScene();
  const observed=message();
  for (const [n,section] of ['wpn_pm','wpn_ak74','wpn_bm16','other'].entries()) {
    observed.inventory.weapon=section;
    scene.update(a,observed,n);
    assert.equal(scene.update(b,message(),n).peers[0].weapon,section==='other'?undefined:section);
  }
  scene.update(a,message([action(1,'down','actor')],32,0.05),6);
  assert.equal(scene.update(b,message(),7).peers[0].weapon,undefined);
});
