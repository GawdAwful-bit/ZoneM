import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { CONTAINER_SCHEMA_VERSION, openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';

const stock = { section: 'ammo_9x18_fmj', count: 2, ammo: 8, condition: 0.875 };
const character = (characterId) => ({ characterId });
const allowed = () => true;
const stash = (worldId, level = 'l01_escape') => ({ worldId, level, containerId: 'test_native_box' });
const pose = (id) => ({ id, level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 });
const move = (itemId, revision, from, to) => ({ itemId, revision, from, to });

function fixture(t, path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 5000 });
  t.after(() => db.close());
  const world = openWorld(db);
  const ledger = openInventory(db, {
    isStockSection: (section) => section === stock.section,
    isTrustedStash: (_level, containerId) => containerId === 'test_native_box',
  });
  function player(id) {
    const characterId = world.character(id).id;
    world.checkpoint([{ characterId, pose: pose(id) }]);
    return characterId;
  }
  function grant(owner) {
    return ledger.grant(owner, randomUUID(), stock).item.id;
  }
  return { db, world, ledger, player, grant };
}

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'zonem-containers-'));
  const path = join(folder, 'world.sqlite');
  t.after(() => {
    for (const extension of ['', '-wal', '-shm', '-journal']) rmSync(path + extension, { force: true });
    rmdirSync(folder);
  });
  return path;
}

test('opening is opt-in and trusted registration isolates identical native names in each world and zone', (t) => {
  const { db, world, player, grant } = fixture(t);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'inventory_containers'").get().n, 0);
  const owner = player('scout');
  const storage = openContainers(db, { authorize: allowed });
  const cordon = stash(world.worldId);
  const garbage = stash(world.worldId, 'l02_garbage');
  assert.throws(() => storage.list(owner, cordon), { code: 'UNKNOWN_CONTAINER' });
  const first = storage.register(cordon);
  assert.deepEqual(first, { ...cordon, revision: 0 });
  assert.deepEqual(storage.register(cordon), first);
  assert.deepEqual(storage.register(garbage), { ...garbage, revision: 0 });

  const id = grant(owner);
  const result = storage.transfer(owner, 'store', [move(id, 0, character(owner), first)]);
  assert.deepEqual(result.items, [{ id, ...stock, owner: null, revision: 1, location: {
    level: cordon.level, containerId: cordon.containerId,
  } }]);
  assert.deepEqual(storage.list(owner, cordon).items, result.items);
  assert.deepEqual(storage.list(owner, garbage), { container: { ...garbage, revision: 0 }, items: [] });
  const otherWorld = fixture(t).world.worldId;
  assert.throws(() => storage.register(stash(otherWorld)), { code: 'CONTAINER_WORLD_MISMATCH' });
  assert.throws(() => storage.list(owner, stash(otherWorld)), { code: 'CONTAINER_WORLD_MISMATCH' });
});

test('migration exposes exact legacy stash lots after registration and preserves their item revisions', (t) => {
  const { db, world, ledger, player, grant } = fixture(t);
  const owner = player('scout');
  const ref = stash(world.worldId);
  const legacy = { level: ref.level, containerId: ref.containerId };
  const legacyId = grant(owner);
  const groundId = grant(owner);
  const old = ledger.drop(owner, 'legacy-stash', legacyId, 0, legacy).item;
  ledger.drop(owner, 'legacy-ground', groundId, 0, { level: ref.level, x: 0, y: 0, z: 0 });

  const storage = openContainers(db, { authorize: allowed });
  assert.equal(db.prepare("SELECT value FROM world_meta WHERE key='containers_schema'").get().value,
    String(CONTAINER_SCHEMA_VERSION));
  const state = storage.register(ref);
  assert.deepEqual(storage.list(owner, ref), { container: state, items: [old] });
  assert.equal(state.revision, 0);

  // Existing inventory writes share the version trigger while the trusted
  // legacy path is still available to the server.
  const direct = grant(owner);
  ledger.drop(owner, 'after-migration', direct, 0, legacy);
  assert.equal(storage.list(owner, ref).container.revision, 1);
  const live = storage.list(owner, ref).container;
  const result = storage.transfer(owner, 'withdraw-legacy', [move(legacyId, 1, live, character(owner))]);
  assert.deepEqual(result.items[0], { id: legacyId, ...stock, owner, revision: 2, location: null });
  assert.equal(result.containers[0].revision, 2);
  assert.equal(storage.list(owner, ref).items[0].id, direct);
  assert.ok(ledger.drops(ref.level).some(({ id }) => id === groundId));
});

test('batches can atomically exchange lots for multiple authorized characters', (t) => {
  const { db, world, ledger, player, grant } = fixture(t);
  const first = player('scout'), second = player('guide'), stranger = player('rival');
  const ref = stash(world.worldId);
  const storage = openContainers(db, {
    authorize({ actor, endpoint, context }) {
      return actor === first && context?.members instanceof Set &&
        (!endpoint.characterId || context.members.has(endpoint.characterId));
    },
  });
  const registered = storage.register(ref);
  const deposited = grant(first);
  const offered = grant(second);
  const trade = [
    move(deposited, 0, character(first), registered),
    move(offered, 0, character(second), character(first)),
  ];
  assert.throws(() => storage.transfer(first, 'exchange', trade, { members: new Set([first]) }),
    { code: 'CONTAINER_ACCESS_DENIED' });
  const context = { members: new Set([first, second]) };
  const result = storage.transfer(first, 'exchange', trade, context);
  assert.equal(result.items[0].owner, null);
  assert.equal(result.items[1].owner, first);
  assert.deepEqual(ledger.owned(second), []);
  assert.throws(() => storage.list(stranger, ref, context), { code: 'CONTAINER_ACCESS_DENIED' });

  const withdraw = [move(deposited, 1, result.containers[0], character(second))];
  assert.equal(storage.transfer(first, 'withdraw-to-guide', withdraw, context).items[0].owner, second);
  assert.throws(() => storage.transfer(first, 'exchange', [trade[0]], context), { code: 'REQUEST_CONFLICT' });
  assert.throws(() => ledger.transfer(first, 'exchange', offered, 1, second), { code: 'REQUEST_CONFLICT' });
  assert.deepEqual(storage.transfer(first, 'exchange', trade), { ...result, replayed: true });
});

test('stale versions and guessed locations cannot withdraw an existing ground or other-zone lot', (t) => {
  const { db, world, ledger, player, grant } = fixture(t);
  const owner = player('scout');
  const storage = openContainers(db, { authorize: allowed });
  const first = storage.register(stash(world.worldId));
  const second = storage.register(stash(world.worldId, 'l02_garbage'));
  const a = grant(owner), b = grant(owner);
  const initial = storage.transfer(owner, 'place-a', [move(a, 0, character(owner), first)]);
  assert.throws(() => storage.transfer(owner, 'stale-container', [move(a, 1, first, character(owner))]),
    { code: 'CONTAINER_CHANGED' });
  assert.throws(() => storage.transfer(owner, 'stale-item', [move(a, 0, initial.containers[0], character(owner))]),
    { code: 'ITEM_CHANGED' });
  assert.throws(() => storage.transfer(owner, 'other-zone', [move(a, 1, second, character(owner))]),
    { code: 'NOT_IN_CONTAINER' });
  ledger.drop(owner, 'ground', b, 0, { level: first.level, x: 1, y: 2, z: 3 });
  assert.throws(() => storage.transfer(owner, 'ground-guess', [move(b, 1, initial.containers[0], character(owner))]),
    { code: 'NOT_IN_CONTAINER' });
  assert.throws(() => storage.transfer(owner, 'duplicate', [
    move(a, 1, initial.containers[0], character(owner)),
    move(a, 2, character(owner), initial.containers[0]),
  ]), RangeError);
});

test('failed batch receipt and enclosing rollback undo items, versions, and all receipts', (t) => {
  const { db, world, ledger, player, grant } = fixture(t);
  const owner = player('scout');
  const storage = openContainers(db, { authorize: allowed });
  const ref = stash(world.worldId);
  const state = storage.register(ref);
  const a = grant(owner), b = grant(owner);
  const moves = [move(a, 0, character(owner), state), move(b, 0, character(owner), state)];
  db.exec(`CREATE TRIGGER reject_test_batch BEFORE INSERT ON inventory_requests
    WHEN NEW.request = 'batch' BEGIN SELECT RAISE(ABORT, 'batch receipt denied'); END;`);
  assert.throws(() => storage.transfer(owner, 'batch', moves), /batch receipt denied/);
  assert.deepEqual(storage.list(owner, ref), { container: state, items: [] });
  assert.equal(ledger.owned(owner).length, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_requests').get().n, 0);
  db.exec('DROP TRIGGER reject_test_batch');

  db.exec('BEGIN IMMEDIATE');
  assert.equal(storage.transfer(owner, 'batch', moves).containers[0].revision, 2);
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_requests').get().n, 0);
  assert.deepEqual(storage.list(owner, ref), { container: state, items: [] });
  const result = storage.transfer(owner, 'batch', moves);
  assert.equal(result.replayed, false);
  assert.equal(result.containers[0].revision, 2);
  assert.equal(storage.list(owner, ref).items.length, 2);
});

test('startup refuses unknown container schema and a container registry bound to another world', (t) => {
  const { db } = fixture(t);
  openContainers(db);
  db.exec("UPDATE world_meta SET value = '2' WHERE key = 'containers_schema'");
  assert.throws(() => openContainers(db), { code: 'UNSUPPORTED_CONTAINER_SCHEMA' });
  db.exec("UPDATE world_meta SET value = '1' WHERE key = 'containers_schema'");
  db.exec("UPDATE world_meta SET value = lower(hex(randomblob(16))) WHERE key = 'world_id'");
  assert.throws(() => openContainers(db), { code: 'CONTAINER_WORLD_MISMATCH' });
});

test('contending characters have one winner, and a disconnected winner can replay after reopening', async (t) => {
  const path = temporary(t);
  const db = new DatabaseSync(path, { timeout: 5000 });
  let ref, state, first, second, id;
  try {
    const world = openWorld(db);
    first = world.character('scout').id;
    second = world.character('guide').id;
    world.checkpoint([{ characterId: first, pose: pose('scout') }, { characterId: second, pose: pose('guide') }]);
    const storage = openContainers(db, { authorize: allowed });
    ref = stash(world.worldId);
    id = randomUUID();
    world.confirmLoot(first, { id, ...stock });
    state = storage.transfer(first, 'deposit', [move(id, 0, character(first), storage.register(ref))]).containers[0];
  } finally {
    db.close();
  }

  const url = new URL('../src/containers.mjs', import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  function contender(actor) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(`
        const { parentPort, workerData } = require('node:worker_threads');
        const { DatabaseSync } = require('node:sqlite');
        import(workerData.url).then(({ openContainers }) => {
          const { path, gate, actor, state, id } = workerData;
          const db = new DatabaseSync(path, { timeout: 5000 });
          try {
            const storage = openContainers(db, { authorize: () => true });
            parentPort.postMessage('ready');
            if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('Missing contender');
            try {
              const result = storage.transfer(actor, 'pickup', [
                { itemId: id, revision: 1, from: state, to: { characterId: actor } },
              ]);
              parentPort.postMessage({ actor, result });
            } catch (error) {
              parentPort.postMessage({ actor, code: error.code });
            }
          } finally {
            db.close();
          }
        });
      `, { eval: true, workerData: { url, path, gate, actor, state, id } });
      let result;
      worker.on('message', (message) => {
        if (message !== 'ready') result = message;
        else if (++ready === 2) {
          Atomics.store(gate, 0, 1);
          Atomics.notify(gate, 0);
        }
      });
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code === 0 && result) resolve(result);
        else reject(new Error(`Container contender exited with code ${code}`));
      });
    });
  }
  const settled = await Promise.allSettled([contender(first), contender(second)]);
  const results = settled.map((entry) => {
    if (entry.status === 'rejected') throw entry.reason;
    return entry.value;
  });
  assert.deepEqual(results.map(({ code }) => code ?? 'OK').sort(), ['CONTAINER_CHANGED', 'OK']);
  const winner = results.find(({ result }) => result);
  const restarted = new DatabaseSync(path);
  try {
    const storage = openContainers(restarted, { authorize: allowed });
    assert.deepEqual(storage.list(first, ref), { container: { ...ref, revision: 2 }, items: [] });
    assert.deepEqual(storage.transfer(winner.actor, 'pickup', [move(id, 1, state, character(winner.actor))]),
      { ...winner.result, replayed: true });
    assert.equal(restarted.prepare('SELECT owner FROM inventory_items WHERE id = ?').get(id).owner, winner.actor);
  } finally {
    restarted.close();
  }
});
