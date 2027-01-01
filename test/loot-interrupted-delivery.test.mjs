import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openLoot } from '../src/loot.mjs';
import { openReceiptJournal } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const grant = section => ({ id: randomUUID(), section, count: 1, ammo: 0, condition: 0.625 });

function character(world, name) {
  const { id } = world.character(name);
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: name } }]);
  return id;
}

function fixture(t) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-loot-interrupted-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), temp);
    rmSync(root, { recursive: true, force: true });
  });
  return { world: join(root, 'world.sqlite'), journal: join(root, 'journal.sqlite') };
}

function usingWorld(path, action) {
  const store = openStore(path, [], true);
  try { return action(store.world); }
  finally { store.close(); }
}

test('retrying an interrupted journal commit does not redeliver a moved lot to its original claimant', t => {
  const paths = fixture(t);
  const item = grant('bandage'), stillOwed = grant('bread');
  const worker = { level: 'l01_escape', epoch: '1'.padStart(29, '0') };
  const target = '17', token = 'i-17-100', sequence = 7;
  const boundPositive = `${sequence} attempt-v1 ${worker.epoch} ${target} ${token}\n` +
    `${sequence} item ${item.section} ${item.count} ${item.condition} ${item.ammo}\n`;
  let claimant, recipient, worldId;
  usingWorld(paths.world, world => {
    worldId = world.worldId;
    claimant = character(world, 'claimant');
    recipient = character(world, 'recipient');
    const journal = openReceiptJournal(paths.journal, { worldId });
    try {
      journal.reserve({ worker, sequence, characterId: claimant, target, token, grant: item });
      // The later world-state test relies on a definitive native receipt.
      assert.equal(journal.recordReply(worker, `${sequence} item bandage 1 0.625 0\n`), undefined);
      assert.equal(journal.recordReply(worker, boundPositive).confirmed, true);
      assert.throws(() => journal.apply(item.id, (id, stock) => {
        assert.equal(id, claimant);
        assert.equal(world.confirmLoot(id, stock), 'queued');
        throw Error('interrupted before journal retirement');
      }), /interrupted before journal retirement/);
    } finally { journal.close(); }

    assert.deepEqual(world.loot.pending(claimant), [item]);
    assert.equal(world.loot.acknowledge(recipient, [item.id]), 0);
    world.inventory.transfer(claimant, 'transfer-1', item.id, 0, recipient);
    world.confirmLoot(claimant, stillOwed);
  });

  usingWorld(paths.world, world => {
    const journal = openReceiptJournal(paths.journal, { worldId });
    try {
      assert.equal(journal.list()[0].characterId, claimant);
      assert.equal(journal.apply(item.id, world.confirmLoot), 'pending');
      assert.deepEqual(journal.list(), []);
    } finally { journal.close(); }
    assert.deepEqual(world.loot.pending(claimant, 1), [stillOwed]);
    assert.deepEqual(world.loot.pending(recipient), []);
    const rejoined = world.liveInventory(claimant, 'fresh-claimant');
    assert.deepEqual(rejoined.next(), [stillOwed]);
    assert.equal(world.loot.acknowledge(claimant, [stillOwed.id, item.id]), 2);
    rejoined.acknowledge([stillOwed.id, item.id]);
    assert.deepEqual(rejoined.next(), []);
    assert.equal(world.inventory.owned(recipient).find(row => row.id === item.id).revision, 1);
    assert.deepEqual(world.liveInventory(recipient, 'fresh-recipient').next(), [item]);
    assert.throws(() => world.confirmLoot(recipient, item), /conflicts/);
  });
});

test('unacknowledged drops and returns stay tied to their inventory revision across restart', t => {
  const paths = fixture(t);
  const dropped = grant('bread'), returned = grant('bandage');
  let owner;
  usingWorld(paths.world, world => {
    owner = character(world, 'scout');
    for (const item of [dropped, returned]) assert.equal(world.confirmLoot(owner, item), 'queued');
    const { level, x, y, z } = cordonSpawn(0);
    const location = { level, x, y, z };
    world.inventory.drop(owner, 'drop-bread', dropped.id, 0, location);
    world.inventory.drop(owner, 'drop-bandage', returned.id, 0, location);
    world.inventory.pickup(owner, 'pickup', returned.id, 1);
  });

  usingWorld(paths.world, world => {
    assert.deepEqual(world.loot.pending(owner), []);
    assert.equal(world.confirmLoot(owner, dropped), 'pending');
    assert.equal(world.confirmLoot(owner, returned), 'pending');
    assert.deepEqual(world.inventory.drops(cordonSpawn(0).level).map(item => item.id), [dropped.id]);
    assert.equal(world.inventory.owned(owner)[0].revision, 2);
    const inventory = world.liveInventory(owner, 'fresh-after-interruption');
    assert.deepEqual(inventory.next(), [returned]);
    assert.equal(world.loot.acknowledge(owner, [returned.id]), 1);
    inventory.acknowledge([returned.id]);
    assert.deepEqual(inventory.next(), []);
    assert.deepEqual(world.loot.pending(owner), []);
  });
});

test('a standalone legacy receipt queue keeps its acknowledgement and replay behavior', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const characterId = randomUUID(), item = grant('bandage');
  db.exec('CREATE TABLE characters (character_id TEXT PRIMARY KEY) STRICT');
  db.prepare('INSERT INTO characters VALUES (?)').run(characterId);
  const loot = openLoot(db);
  assert.equal(loot.enqueue(characterId, item), 'queued');
  assert.deepEqual(loot.pending(characterId), [item]);
  assert.equal(loot.acknowledge(characterId, [item.id]), 1);
  assert.equal(loot.enqueue(characterId, item), 'acknowledged');
  assert.deepEqual(loot.pending(characterId), []);
});
