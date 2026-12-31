import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { openDepletion } from '../src/depletion.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';

const ammo = { section: 'ammo_9x18_fmj', count: 3, ammo: 8, condition: 0.875 };
const bandage = { section: 'bandage', count: 3, ammo: 0, condition: 1 };
const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const position = { level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };

function open(path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 5000 });
  const world = openWorld(db);
  const inventory = openInventory(db, { isStockSection: () => true });
  const depletion = openDepletion(db);
  const character = (player) => {
    const id = world.character(player).id;
    world.checkpoint([{ characterId: id, pose: { id: player, ...position } }]);
    return id;
  };
  const grant = (owner, stock, id = randomUUID()) => inventory.grant(owner, id, stock).item;
  return { db, world, inventory, depletion, character, grant };
}

function memory(t) {
  const fixture = open();
  t.after(() => fixture.db.close());
  return fixture;
}

function pathFor(t) {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-depletion-'));
  const path = join(directory, 'world.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true });
    rmdirSync(directory);
  });
  return path;
}

test('spending rounds projects remaining full and partial boxes without changing grant or loot receipts', (t) => {
  const { world, inventory, depletion, character } = memory(t);
  const owner = character('scout');
  const id = randomUUID();
  const receipt = { id, ...ammo };
  assert.equal(world.confirmLoot(owner, receipt), 'queued');
  const item = inventory.owned(owner)[0];
  assert.deepEqual(depletion.remaining(item), [item]);
  assert.equal(depletion.hasConsumption(id), false);

  const result = depletion.consume(owner, ammo.section, 3, 'three-rounds');
  assert.deepEqual(result, { section: ammo.section, units: 3, allocations: [{ id, units: 3 }], replayed: false });
  const remaining = depletion.remaining(item);
  assert.equal(remaining.length, 2);
  assert.deepEqual(remaining.map(({ count, ammo }) => [count, ammo]), [[2, 8], [1, 5]]);
  assert.equal(remaining.reduce((total, box) => total + box.count * box.ammo, 0), 21);
  for (const box of remaining) {
    assert.match(box.id, v4);
    assert.equal(box.owner, owner);
    assert.equal(box.condition, ammo.condition);
    assert.notEqual(box.id, id);
  }
  assert.notEqual(remaining[0].id, remaining[1].id);
  assert.deepEqual(depletion.remaining(item), remaining);
  assert.equal(depletion.hasConsumption(id), true);
  assert.deepEqual(inventory.owned(owner), [item]);
  assert.deepEqual(world.loot.pending(owner), [receipt]);
  assert.equal(world.confirmLoot(owner, receipt), 'pending');
  assert.deepEqual(inventory.owned(owner), [item]);
  assert.deepEqual(depletion.remaining(item), remaining);
  assert.deepEqual(depletion.consume(owner, ammo.section, 3, 'three-rounds'), { ...result, replayed: true });

  depletion.consume(owner, ammo.section, 5, 'rest-of-box');
  assert.deepEqual(depletion.remaining(item), [remaining[0]]);
  depletion.consume(owner, ammo.section, 16, 'last-boxes');
  assert.deepEqual(depletion.remaining(item), []);
  assert.equal(depletion.hasConsumption(id), true);
  assert.deepEqual(world.loot.pending(owner), [receipt]);
});

test('non-ammo spends whole items and preserves native ammunition metadata', (t) => {
  const { depletion, character, grant } = memory(t);
  const actor = character('guide');
  const equipment = grant(actor, { section: 'wpn_pm', count: 2, ammo: 7, condition: 0.5 });
  const first = depletion.consume(actor, equipment.section, 1, 'use-item');
  assert.deepEqual(first.allocations, [{ id: equipment.id, units: 1 }]);
  const [rest] = depletion.remaining(equipment);
  assert.notEqual(rest.id, equipment.id);
  assert.equal(rest.count, 1);
  assert.equal(rest.ammo, 7);
  assert.equal(rest.condition, 0.5);
  assert.throws(() => depletion.consume(actor, equipment.section, 2, 'not-rounds'), { code: 'INSUFFICIENT_UNITS' });
  depletion.consume(actor, equipment.section, 1, 'last-item');
  assert.deepEqual(depletion.remaining(equipment), []);
});

test('allocates a single spend over multiple owned lots deterministically and excludes drops and other owners', (t) => {
  const { inventory, depletion, character, grant } = memory(t);
  const actor = character('scout'), other = character('guide');
  const one = grant(actor, { ...bandage, count: 2 }, '00000000-0000-4000-8000-000000000002');
  const two = grant(actor, { ...bandage, count: 2 }, '00000000-0000-4000-8000-000000000004');
  const dropped = grant(actor, bandage, '00000000-0000-4000-8000-000000000001');
  const foreign = grant(other, bandage, '00000000-0000-4000-8000-000000000003');
  inventory.drop(actor, 'ground', dropped.id, 0, position);

  assert.throws(() => depletion.consume(actor, bandage.section, 5, 'too-many'), { code: 'INSUFFICIENT_UNITS' });
  assert.equal(depletion.hasConsumption(one.id), false);
  assert.equal(depletion.hasConsumption(two.id), false);
  assert.deepEqual(depletion.consume(actor, bandage.section, 3, 'use-three').allocations, [
    { id: one.id, units: 2 },
    { id: two.id, units: 1 },
  ]);
  assert.deepEqual(depletion.remaining(one), []);
  assert.equal(depletion.remaining(two)[0].count, 1);
  assert.equal(depletion.hasConsumption(dropped.id), false);
  assert.equal(depletion.hasConsumption(foreign.id), false);

  const moved = inventory.transfer(other, 'give', foreign.id, 0, actor).item;
  assert.deepEqual(depletion.consume(actor, bandage.section, 2, 'use-transferred').allocations, [
    { id: moved.id, units: 2 },
  ]);
  assert.equal(depletion.remaining(moved)[0].count, 1);
});

test('validates request and projection arguments and shares the inventory request keyspace', (t) => {
  const { inventory, depletion, character, grant } = memory(t);
  const actor = character('scout');
  const item = grant(actor, bandage);
  for (const args of [
    ['invalid', bandage.section, 1, 'a'], [actor, '../bandage', 1, 'a'],
    [actor, bandage.section, 0, 'a'], [actor, bandage.section, -1, 'a'],
    [actor, bandage.section, 1.5, 'a'], [actor, bandage.section, Infinity, 'a'],
    [actor, bandage.section, Number.MAX_SAFE_INTEGER + 1, 'a'], [actor, bandage.section, '1', 'a'],
    [actor, bandage.section, 1, 'request with spaces'], [actor, bandage.section, 1, 'a'.repeat(65)],
  ]) assert.throws(() => depletion.consume(...args), RangeError);
  assert.throws(() => depletion.consume(randomUUID(), bandage.section, 1, 'unknown'), { code: 'UNKNOWN_CHARACTER' });
  assert.throws(() => depletion.remaining({ ...item, id: randomUUID() }), { code: 'UNKNOWN_ITEM' });
  assert.throws(() => depletion.remaining({ ...item, count: 16 }), { code: 'ITEM_CHANGED' });
  assert.throws(() => depletion.hasConsumption('invalid'), RangeError);

  depletion.consume(actor, bandage.section, 1, 'action');
  assert.throws(() => depletion.consume(actor, bandage.section, 2, 'action'), { code: 'REQUEST_CONFLICT' });
  assert.throws(() => depletion.consume(actor, ammo.section, 1, 'action'), { code: 'REQUEST_CONFLICT' });
  assert.throws(() => inventory.drop(actor, 'action', item.id, 0, position), { code: 'REQUEST_CONFLICT' });
});

test('receipt failure and an enclosing rollback undo depletion for every affected lot', (t) => {
  const { db, depletion, character, grant } = memory(t);
  const actor = character('scout');
  const first = grant(actor, { ...bandage, count: 1 });
  const second = grant(actor, { ...bandage, count: 1 });
  db.exec(`CREATE TRIGGER refuse_consume BEFORE INSERT ON inventory_requests
    WHEN NEW.request = 'batch' BEGIN SELECT RAISE(ABORT, 'receipt failure'); END;`);
  assert.throws(() => depletion.consume(actor, bandage.section, 2, 'batch'), /receipt failure/);
  assert.equal(depletion.hasConsumption(first.id), false);
  assert.equal(depletion.hasConsumption(second.id), false);
  db.exec('DROP TRIGGER refuse_consume');

  db.exec('BEGIN IMMEDIATE');
  depletion.consume(actor, bandage.section, 2, 'batch');
  assert.equal(depletion.hasConsumption(first.id), true);
  assert.equal(depletion.hasConsumption(second.id), true);
  db.exec('ROLLBACK');
  assert.equal(depletion.hasConsumption(first.id), false);
  assert.equal(depletion.hasConsumption(second.id), false);
  assert.equal(depletion.consume(actor, bandage.section, 2, 'batch').replayed, false);
});

test('reopening preserves consumption receipts, deterministic projection IDs, and original item metadata', (t) => {
  const path = pathFor(t);
  let actor, item, projected, receipt;
  const first = open(path);
  try {
    actor = first.character('scout');
    item = first.grant(actor, ammo);
    receipt = first.depletion.consume(actor, ammo.section, 1, 'spend');
    projected = first.depletion.remaining(item);
  } finally {
    first.db.close();
  }
  const second = open(path);
  try {
    assert.deepEqual(second.depletion.consume(actor, ammo.section, 1, 'spend'), { ...receipt, replayed: true });
    assert.deepEqual(second.depletion.remaining(item), projected);
    assert.equal(second.depletion.hasConsumption(item.id), true);
    assert.deepEqual(second.inventory.grant(actor, item.id, ammo), { item, replayed: true });
    assert.deepEqual(second.inventory.owned(actor), [item]);
  } finally {
    second.db.close();
  }
});

test('concurrent connections cannot consume the same final unit twice', async (t) => {
  const path = pathFor(t);
  const initial = open(path);
  let actor, item;
  try {
    actor = initial.character('scout');
    item = initial.grant(actor, { ...ammo, count: 1, ammo: 1 });
  } finally {
    initial.db.close();
  }

  const url = new URL('../src/depletion.mjs', import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  const spend = (requestId) => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      import(workerData.url).then(({ openDepletion }) => {
        const { path, gate, actor, section, requestId } = workerData;
        const db = new DatabaseSync(path, { timeout: 5000 });
        try {
          const depletion = openDepletion(db);
          parentPort.postMessage('ready');
          if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('Missing contender');
          try {
            depletion.consume(actor, section, 1, requestId);
            parentPort.postMessage('spent');
          } catch (error) {
            parentPort.postMessage(error.code);
          }
        } finally {
          db.close();
        }
      });
    `, { eval: true, workerData: { url, path, gate, actor, section: ammo.section, requestId } });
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
      else reject(new Error(`Depletion contender exited with code ${code}`));
    });
  });
  const settled = await Promise.allSettled([spend('shot-one'), spend('shot-two')]);
  const results = settled.map((entry) => {
    if (entry.status === 'rejected') throw entry.reason;
    return entry.value;
  });
  assert.deepEqual(results.sort(), ['INSUFFICIENT_UNITS', 'spent']);
  const after = open(path);
  try {
    assert.deepEqual(after.depletion.remaining(item), []);
    assert.deepEqual(after.inventory.owned(actor), [item]);
    assert.equal(after.db.prepare('SELECT count(*) AS n FROM inventory_requests').get().n, 1);
  } finally {
    after.db.close();
  }
});
