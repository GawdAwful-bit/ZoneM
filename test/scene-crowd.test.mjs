import assert from 'node:assert/strict';
import test from 'node:test';
import { createScene } from '../src/scene.mjs';
import { cordonSpawn, indexWorld } from '../src/world.mjs';

const viewer = { ...cordonSpawn(0), id:'viewer' };
const peer = (id,x) => ({ ...viewer, id, x:viewer.x + x, flags:2 });
const sample = (hp=1) => ({
  inventory: { hp, weapon:'wpn_mp133', loaded:3, reserve:6, outfit:'stalker_drought_outfit' },
  actions: hp <= 0.05 ? [{ type:'down', id:'actor', seq:1, count:0 }] : [], rows: [],
});

test('a late nearby arrival gets the same equipment and aid slot as its movement pose in a packed crowd', () => {
  const scene = createScene();
  const poses = Array.from({ length:120 }, (_,i) => peer('far' + i, 90 - Math.floor(i / 3)));
  poses.push(peer('last', 1));
  for (const pose of poses) scene.update(pose, sample(pose.id === 'last' ? 0.05 : 1), 1);
  const { peers } = scene.update(viewer, sample(), 2);
  const visible = indexWorld([...poses,viewer].map(pose => ({pose})))(viewer).slice(1);
  assert.equal(peers.length,47);
  assert.equal(peers[0].id,'last');
  assert.equal(peers[0].hp,0);
  assert.equal(peers[0].weapon,undefined);
  assert.equal(peers[1].outfit,'stalker_drought_outfit');
  assert.deepEqual(peers.map(row => row.id),visible.map(p => p.id));
  scene.leave('last');
  assert.equal(scene.update(viewer,sample(),3).peers[0].id,visible[1].id);
});

test('a configured visibility budget applies to nearby appearance and vitals as well as poses', () => {
  const scene = createScene(undefined,undefined,undefined,undefined,undefined,{visibilityRadius:25,maxVisible:2});
  const publish = (pose, at=5000) => scene.update(pose,sample(),at);
  publish(peer('expired',1),1999);
  publish(peer('outside',25.1));
  publish({ ...peer('elsewhere',2),level:'l02_garbage' });
  const ids = () => publish(viewer).peers.map(row => row.id);
  assert.deepEqual(ids(),[]);
  publish(peer('edge',25));
  assert.deepEqual(ids(),['edge']);
  for (const id of ['c','b','a']) publish(peer(id,5));
  assert.deepEqual(ids(),['a','b']);
  scene.transfer('a');
  assert.deepEqual(ids(),['b','c']);
});
