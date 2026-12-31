import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { withStashViews } from '../client/stash-view.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createScene } from '../src/scene.mjs';
import { createStashScene } from '../src/stash-scene.mjs';

const origin = { level: 'l01_escape', x: -220, y: -20, z: -168 };
const worldId = '0'.repeat(32);
const stash = () => ({ request: 'deploy', backpackId: randomUUID(), revision: 0 });
const sceneMessage = (input) => ({
  type: 'scene', stash: input, inventory: { weapon: 'wpn_pm', hp: 1, loaded: 8, reserve: 0 }, actions: [],
});

function fixture(t, { allowSpend = true } = {}) {
  const db = new DatabaseSync(':memory:');
  const world = openWorld(db);
  const inventory = openInventory(db, { isStockSection: (section) => ['itm_backpack', 'bandage'].includes(section) });
  const sessions = new Map();
  function join(id, characterId = world.character(id).id) {
    const handle = Symbol(id);
    const pose = { ...origin, id, yaw: 0 };
    world.checkpoint([{ characterId, pose }]);
    sessions.set(handle, { active: true, characterId, pose });
    return handle;
  }
  const alpha = join('alpha');
  const bravo = join('bravo');
  const named = new Map(), calls = [];
  let save = 0, beforeProbe, beforeInspect, reachable = true;
  const worker = {
    async send(op, ref) {
      calls.push(op);
      if (op === 'probe') {
        await beforeProbe?.();
        return { status: 'anchor', position: { ...ref.position, levelVertex: 10, gameVertex: 20 } };
      }
      if (op === 'create')
        named.set(ref.containerId, { status: 'ready', position: { ...ref.position, levelVertex: 10 }, nativeId: 100, items: [] });
      if (op === 'inspect') await beforeInspect?.();
      return named.get(ref.containerId);
    },
    async snapshot() {
      calls.push('snapshot');
      return { stem: `save-${++save}` };
    },
  };
  const liveSession = (handle) => sessions.get(handle);
  const stashes = openStashWorld(db, { enabled: true, worldId: world.worldId, liveSession,
    placement: (live) => live.pose, reachable: () => reachable, canSpend: () => allowSpend, workerFor: () => worker });
  const adapter = createStashScene({ enabled: true, worldId: world.worldId, stashes, liveSession });
  t.after(async () => { await adapter.close(); db.close(); });
  const scene = createScene();
  let sequence = 0;
  function dispatch(handle, message) {
    message = { ...message, seq: sequence++ };
    return adapter.dispatch(handle, message, scene.update(sessions.get(handle)?.pose ?? origin, message, 100));
  }
  function grant(handle, id) {
    inventory.grant(sessions.get(handle).characterId, id, { section: 'itm_backpack', count: 1, ammo: 0, condition: 1 });
  }
  return { db, worldId: world.worldId, inventory, sessions, alpha, bravo, join, dispatch, grant, calls, named,
    setReachable(value) { reachable = value; },
    pauseProbe(fn) { beforeProbe = fn; }, pauseInspect(fn) { beforeInspect = fn; } };
}

test('the scene adapter forwards only validated placement intents and spends only an existing owned backpack', async (t) => {
  const f = fixture(t);
  const input = stash();
  const message = sceneMessage(input);
  assert.equal(f.dispatch(Symbol('unauthenticated'), message), undefined);
  assert.equal(f.dispatch(f.alpha, { ...message, inventory: null }), undefined);
  for (const extra of [{ x: 1 }, { section: 'inv_backpack' }, { characterId: randomUUID() }, { nativeId: 100 }]) {
    const response = await f.dispatch(f.alpha, sceneMessage({ ...input, ...extra }));
    assert.equal(response.code, 'INVALID_STASH_REQUEST');
  }
  assert.equal((await f.dispatch(f.alpha, message)).code, 'STASH_BACKPACK_UNAVAILABLE');
  f.grant(f.alpha, input.backpackId);
  assert.equal((await f.dispatch(f.bravo, message)).code, 'STASH_BACKPACK_UNAVAILABLE');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.db.prepare('SELECT count(*) AS count FROM inventory_items').get().count, 1);

  const result = await f.dispatch(f.alpha, message);
  assert.deepEqual(result, { type: 'stash-result', request: 'deploy', ok: true,
    container: { worldId: f.worldId, level: origin.level, containerId: result.container.containerId, revision: 0 },
    position: origin });
  assert.deepEqual(f.calls, ['probe', 'create', 'snapshot', 'snapshot', 'inspect', 'inspect']);
  assert.ok(f.inventory.depletion.hasConsumption(input.backpackId));
  assert.equal((await f.dispatch(f.alpha, sceneMessage({ ...input, revision: 1 }))).code, 'STASH_REQUEST_CONFLICT');
  assert.deepEqual(await f.dispatch(f.alpha, message), result);
  assert.equal(f.calls.filter((op) => op === 'create').length, 1);
});

test('a downed scene or denied custody never reaches native placement', async (t) => {
  const f = fixture(t, { allowSpend: false });
  const input = stash();
  f.grant(f.alpha, input.backpackId);
  const message = sceneMessage(input);
  assert.equal((await f.dispatch(f.alpha, message)).code, 'STASH_BACKPACK_UNAVAILABLE');
  assert.equal(f.dispatch(f.alpha, { ...message,
    inventory: { ...message.inventory, hp: 0.05 }, actions: [{ seq: 1, type: 'down', id: 'alpha', count: 0 }] }), undefined);
  assert.deepEqual(f.calls, []);
  assert.equal(f.inventory.depletion.hasConsumption(input.backpackId), false);
});

test('a duplicate is coalesced and an old socket cannot receive a completion or spend on the new session', async (t) => {
  const f = fixture(t);
  const input = stash();
  f.grant(f.alpha, input.backpackId);
  const started = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  f.pauseProbe(() => { started.resolve(); return unblock.promise; });
  const message = sceneMessage(input);
  const pending = f.dispatch(f.alpha, message);
  try {
    await started.promise;
    assert.equal(f.dispatch(f.alpha, message), undefined);
    assert.equal((await f.dispatch(f.alpha, sceneMessage({ ...input, revision: 1 }))).code, 'STASH_REQUEST_CONFLICT');
    const characterId = f.sessions.get(f.alpha).characterId;
    f.sessions.delete(f.alpha);
    const resumed = f.join('alpha', characterId);
    assert.equal((await f.dispatch(resumed, message)).code, 'STASH_BUSY');
    unblock.resolve();
    assert.equal(await pending, undefined);
    assert.equal(f.inventory.depletion.hasConsumption(input.backpackId), false);
    assert.equal((await f.dispatch(resumed, message)).ok, true);
    assert.equal(f.calls.filter((op) => op === 'create').length, 1);
  } finally {
    unblock.resolve();
  }
});

test('a reconnect after the backpack spend can retrieve the same durable placement', async (t) => {
  const f = fixture(t);
  const input = stash();
  f.grant(f.alpha, input.backpackId);
  const started = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  let reads = 0;
  f.pauseInspect(() => {
    if (++reads === 2) { started.resolve(); return unblock.promise; }
  });
  const message = sceneMessage(input);
  const pending = f.dispatch(f.alpha, message);
  try {
    await started.promise;
    const old = f.sessions.get(f.alpha);
    const committed = f.db.prepare('SELECT id, checkpoint FROM test_native_stashes').get();
    assert.ok(committed.checkpoint);
    assert.ok(f.inventory.depletion.hasConsumption(input.backpackId));
    f.sessions.delete(f.alpha);
    const resumed = f.join('alpha', old.characterId);
    unblock.resolve();
    assert.equal(await pending, undefined);
    const replay = await f.dispatch(resumed, message);
    assert.equal(replay.container.containerId, committed.id);
    assert.equal(f.calls.filter((op) => op === 'create').length, 1);
    assert.equal(f.calls.filter((op) => op === 'snapshot').length, 2);
  } finally {
    unblock.resolve();
  }
});

test('a second admitted actor discovers a checkpointed stash and opens only worker-verified stock contents', async (t) => {
  const f = fixture(t);
  const bag = stash();
  f.grant(f.alpha, bag.backpackId);
  const discover = sceneMessage({ action: 'nearby', request: 'browse' });
  assert.equal(f.dispatch(Symbol('guest'), discover),undefined);
  assert.deepEqual((await f.dispatch(f.bravo,discover)).stashes,[]);

  const placement = await f.dispatch(f.alpha,sceneMessage(bag));
  const { container, position } = placement;
  const { containerId } = container;
  const look = sceneMessage({ action: 'view', request: 'open', containerId });
  const start = f.calls.length;
  assert.deepEqual(await f.dispatch(f.bravo,discover),{
    type: 'stash-result', action: 'nearby', request: 'browse', ok: true, stashes: [{container,position}],
  });
  assert.equal(f.calls.length,start);
  assert.deepEqual(await f.dispatch(f.bravo,look),{
    type: 'stash-result', action: 'view', request: 'open', ok: true, container, position, items: [],
  });
  assert.equal(f.calls.at(-1),'inspect');

  const generation = randomUUID();
  const launcher = withStashViews({session() {}, reset() {}, attach() {}, rows() {return [];}, receive() {}});
  launcher.session({ worldId: f.worldId,characterId: f.sessions.get(f.bravo).characterId,level: origin.level,generation });
  const request = launcher.open(containerId);
  const wire = sceneMessage();
  launcher.attach(generation + ' 7 0 wpn_pm 8 32\nEND\n',wire,performance.now(),true);
  assert.deepEqual(wire.stash,{action:'view',request,containerId});
  assert.deepEqual(launcher.receive(await f.dispatch(f.bravo,wire)),{
    type:'stash-result',action:'view',request,generation,ok:true,container,position,items:[],
  });

  const lot = randomUUID(), characterId = f.sessions.get(f.alpha).characterId;
  const stock = { section: 'bandage', count: 1, ammo: 0, condition: 0.75 };
  f.inventory.grant(characterId,lot,stock);
  const ledger = openContainers(f.db,{authorize: () => true});
  ledger.transfer(characterId,'verified-fixture',[{itemId:lot,revision:0,from:{characterId},to:container}]);
  assert.equal((await f.dispatch(f.bravo,look)).code,'STASH_VIEW_UNAVAILABLE');
  f.named.get(containerId).items = [{id:lot,nativeId:101,section:stock.section,condition:stock.condition}];
  const read = await f.dispatch(f.bravo,look);
  assert.equal(read.ok,true);
  assert.deepEqual(read.items,[{id:lot,revision:1,...stock}]);
  assert.equal(read.container.revision,1);
  assert.equal(Object.hasOwn(read,'checkpoint'),false);
  assert.equal(Object.hasOwn(read.position,'levelVertex'),false);

  const bravo = f.sessions.get(f.bravo);
  f.setReachable(false);
  assert.deepEqual((await f.dispatch(f.bravo,discover)).stashes,[]);
  assert.equal((await f.dispatch(f.bravo,look)).code,'STASH_VIEW_UNAVAILABLE');
  f.setReachable(true);
  for (const outside of [{ y: origin.y + 4 }, { level: 'l02_garbage' }]) {
    bravo.pose = { ...bravo.pose,...outside };
    assert.deepEqual((await f.dispatch(f.bravo,discover)).stashes,[]);
    assert.equal((await f.dispatch(f.bravo,look)).code,'STASH_VIEW_UNAVAILABLE');
    bravo.pose = { ...origin,id: 'bravo',yaw: 0 };
  }
  assert.equal((await f.dispatch(f.bravo,sceneMessage({ ...look.stash,nativeId: 100 }))).code,'INVALID_STASH_REQUEST');
  assert.equal((await f.dispatch(f.bravo,sceneMessage({ ...look.stash,containerId: randomUUID() }))).code,'STASH_VIEW_UNAVAILABLE');
  assert.equal(f.calls.filter(op => op === 'create').length,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory_consumption').get().n,1);
});

test('a stash open loses its reply on departure and rechecks reach after native inspection', async (t) => {
  const f = fixture(t);
  const bag = stash();
  f.grant(f.alpha,bag.backpackId);
  const placement = await f.dispatch(f.alpha,sceneMessage(bag));
  const message = sceneMessage({action:'view',request:'read',containerId:placement.container.containerId});
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  f.pauseInspect(() => { started.resolve(); return resume.promise; });
  const pending = f.dispatch(f.bravo,message);
  try {
    await started.promise;
    assert.equal(f.dispatch(f.bravo,message),undefined);
    assert.equal((await f.dispatch(f.bravo,sceneMessage({action:'nearby',request:'read'}))).code,'STASH_REQUEST_CONFLICT');
    f.sessions.delete(f.bravo);
    resume.resolve();
    assert.equal(await pending,undefined);
  } finally {
    resume.resolve();
  }
  const active = f.join('bravo');
  f.pauseInspect(() => { f.sessions.get(active).pose.x += 4; });
  assert.equal((await f.dispatch(active,message)).code,'STASH_VIEW_UNAVAILABLE');
});

test('pending dispatch is bounded and shutdown drains authority work without sending stale results', async () => {
  const completion = Promise.withResolvers();
  let calls = 0;
  const handles = Array.from({ length: 9 }, () => ({ active: true, characterId: randomUUID(), pose: origin }));
  const adapter = createStashScene({ enabled: true, worldId,
    stashes: { async place() { calls++; await completion.promise; } }, liveSession: (handle) => handle });
  const accepted = { type: 'scene', down: false };
  const running = handles.slice(0, 8).map((handle) => adapter.dispatch(handle, sceneMessage(stash()), accepted));
  assert.equal((await adapter.dispatch(handles[8], sceneMessage(stash()), accepted)).code, 'STASH_BUSY');
  assert.equal(calls, 8);
  const stopped = adapter.close();
  assert.equal(adapter.dispatch(handles[8], sceneMessage(stash()), accepted), undefined);
  completion.resolve();
  assert.deepEqual(await Promise.all(running), Array(8).fill(undefined));
  await stopped;
});

test('the adapter is opt-in and exposes no internal errors or native handles', async () => {
  assert.throws(() => createStashScene(), /explicit enablement/);
  const handle = { active: true, characterId: randomUUID(), pose: origin };
  const internal = Error('private worker path');
  const warnings = [];
  const adapter = createStashScene({ enabled: true, worldId, stashes: { place() { throw internal; } },
    liveSession: (handle) => handle, onError: (error) => warnings.push(error) });
  const result = await adapter.dispatch(handle, sceneMessage(stash()), { type: 'scene', down: false });
  assert.deepEqual(result, { type: 'stash-result', request: 'deploy', ok: false, code: 'STASH_UNAVAILABLE' });
  assert.deepEqual(warnings, [internal]);
  await adapter.close();
});
