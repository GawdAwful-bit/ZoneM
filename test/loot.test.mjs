import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openLoot } from '../src/loot.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

function database(path = ':memory:') {
  const db = new DatabaseSync(path);
  const world = openWorld(db);
  const loot = openLoot(db);
  return { db, world, loot };
}

function character(world, player) {
  const { id } = world.character(player);
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: player } }]);
  return id;
}

const grant = () => ({ id: randomUUID(), section: 'wpn_pm', count: 1, condition: 0.625, ammo: 7 });

test('replays the same receipt after a restart and retains deduplication after acknowledgement', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-loot-test-'));
  const path = join(dir, 'world.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const item = grant();
  let characterId;

  {
    const { db, world, loot } = database(path);
    try {
      db.exec('PRAGMA journal_mode = WAL');
      characterId = character(world, 'scout');
      assert.equal(loot.enqueue(characterId, item), 'queued');
      assert.equal(loot.enqueue(characterId, item), 'pending');
      assert.deepEqual(loot.pending(characterId), [item]);
      // Simulate a sent frame with no acknowledgement before the server stops.
    } finally {
      db.close();
    }
  }
  {
    const { db, world, loot } = database(path);
    try {
      assert.equal(world.character('scout').id, characterId);
      assert.deepEqual(loot.pending(characterId), [item]);
      assert.deepEqual(loot.pending(characterId), [item]);
      assert.equal(loot.acknowledge(characterId, [item.id, item.id]), 1);
      assert.equal(loot.acknowledge(characterId, [item.id]), 0);
    } finally {
      db.close();
    }
  }
  {
    const { db, loot } = database(path);
    try {
      assert.equal(loot.enqueue(characterId, item), 'acknowledged');
      assert.deepEqual(loot.pending(characterId), []);
      assert.throws(() => loot.enqueue(characterId, { ...item, ammo: 0 }), /conflicts/);
    } finally {
      db.close();
    }
  }
});

test('reads and acknowledges only the selected character and rejects receipt reassignment', (t) => {
  const { db, world, loot } = database();
  t.after(() => db.close());
  const alice = character(world, 'alice');
  const bob = character(world, 'bob');
  const item = grant();
  assert.throws(() => loot.enqueue(world.character('new').id, item), /checkpointed/);
  assert.equal(loot.enqueue(alice, item), 'queued');
  assert.throws(() => loot.enqueue(bob, item), /conflicts/);
  assert.deepEqual(loot.pending(bob), []);
  const own = grant();
  loot.enqueue(bob, own);
  assert.equal(loot.acknowledge(bob, [item.id, randomUUID(), own.id]), 1);
  assert.deepEqual(loot.pending(alice), [item]);
  assert.deepEqual(loot.pending(bob), []);
});

test('bounded batches preserve order and support individual out-of-order acknowledgements', (t) => {
  const { db, world, loot } = database();
  t.after(() => db.close());
  const id = character(world, 'scout');
  const items = Array.from({ length: 19 }, grant);
  for (const item of items) loot.enqueue(id, item);
  assert.deepEqual(loot.pending(id), items.slice(0, 8));
  assert.deepEqual(loot.pending(id, 16), items.slice(0, 16));
  assert.equal(loot.acknowledge(id, [items[4].id, items[2].id]), 2);
  assert.deepEqual(loot.pending(id), items.filter((_, i) => i !== 2 && i !== 4).slice(0, 8));
  assert.equal(loot.acknowledge(id, []), 0);
  assert.throws(() => loot.pending(id, 17), RangeError);
});

test('validates confirmed item fields and rejects malformed acknowledgement batches before writing', (t) => {
  const { db, world, loot } = database();
  t.after(() => db.close());
  const id = character(world, 'scout');
  const item = grant();
  for (const changed of [
    { id: '123' }, { section: 'wpn_pm\n' }, { section: 'not an item' },
    { count: 0 }, { count: 2.5 }, { condition: NaN }, { condition: 1.01 },
    { ammo: -1 }, { ammo: 101 },
  ]) assert.throws(() => loot.enqueue(id, { ...item, ...changed }), RangeError);
  assert.deepEqual(loot.pending(id), []);

  loot.enqueue(id, item);
  assert.throws(() => loot.acknowledge(id, [item.id, '123']), RangeError);
  assert.throws(() => loot.acknowledge(id, Array(33).fill(item.id)), RangeError);
  assert.throws(() => loot.acknowledge(id, [item.id, ,]), RangeError);
  assert.deepEqual(loot.pending(id), [item]);
});
