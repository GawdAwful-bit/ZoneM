import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const ground = { level: 'l01_escape', x: -220, y: -19, z: -168 };
const stock = { section: 'ammo_9x18_fmj', count: 2, ammo: 6, condition: 0.875 };
const stash = { level: 'l01_escape', containerId: 'esc_inventory_box_0000' };
const policy = {
  isStockSection: (section) => section === stock.section || section === 'wpn_pm',
  isTrustedStash: (level, id) => level === stash.level && id === stash.containerId,
};

function open(t, path = ':memory:', checks = policy) {
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const world = openWorld(db);
  const ledger = openInventory(db, checks);
  function character(player) {
    const characterId = world.character(player).id;
    world.checkpoint([{ characterId, pose: { ...cordonSpawn(0), id: player } }]);
    return characterId;
  }
  return { db, world, ledger, character };
}

test('trusted grants retain native metadata and reject forged or conflicting grants', (t) => {
  const { db, ledger, character } = open(t);
  const owner = character('scout');
  const other = character('guide');
  const id = randomUUID();
  assert.throws(() => openInventory(db), TypeError);
  assert.throws(() => ledger.grant(randomUUID(), id, stock), { code: 'UNKNOWN_CHARACTER' });
  assert.throws(() => ledger.grant(owner, id, { ...stock, section: 'mod_item' }), { code: 'UNTRUSTED_STOCK' });
  for (const changed of [{ section: '../' }, { count: 0 }, { count: 2.5 }, { ammo: '6' }, { condition: NaN }]) {
    assert.throws(() => ledger.grant(owner, id, { ...stock, ...changed }), RangeError);
  }
  assert.deepEqual(ledger.owned(owner), []);
  const expected = { id, ...stock, owner, location: null, revision: 0 };
  assert.deepEqual(ledger.grant(owner, id, stock), { item: expected, replayed: false });
  assert.deepEqual(ledger.grant(owner, id, stock), { item: expected, replayed: true });
  assert.throws(() => ledger.grant(other, id, stock), { code: 'GRANT_CONFLICT' });
  assert.throws(() => ledger.grant(owner, id, { ...stock, ammo: 7 }), { code: 'GRANT_CONFLICT' });
  assert.deepEqual(ledger.owned(owner), [expected]);
});

test('drop, contested pickup, and direct transfer preserve single ownership across database connections', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-inventory-'));
  const path = join(dir, 'world.sqlite');
  const first = open(t, path);
  const second = open(t, path);
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const { ledger } = first;
  const owner = first.character('scout');
  const receiver = first.character('guide');
  const rival = first.character('rival');
  const id = randomUUID();
  const original = ledger.grant(owner, id, stock).item;

  assert.throws(() => ledger.drop(rival, 'drop', id, 0, ground), { code: 'NOT_OWNED' });
  assert.throws(() => ledger.pickup(receiver, 'take', id, 0), { code: 'NOT_DROPPED' });
  const dropped = ledger.drop(owner, 'drop', id, 0, ground).item;
  assert.deepEqual(dropped, { ...original, owner: null, location: ground, revision: 1 });
  assert.deepEqual(ledger.owned(owner), []);
  assert.deepEqual(second.ledger.drops(ground.level), [dropped]);
  assert.deepEqual(second.ledger.drops('l02_garbage'), []);

  const picked = second.ledger.pickup(receiver, 'take', id, dropped.revision).item;
  assert.deepEqual(picked, { ...original, owner: receiver, revision: 2 });
  assert.throws(() => ledger.pickup(rival, 'take', id, dropped.revision), { code: 'ITEM_CHANGED' });
  assert.throws(() => ledger.transfer(owner, 'transfer', id, 2, rival), { code: 'NOT_OWNED' });
  assert.throws(() => ledger.transfer(receiver, 'transfer', id, 2, randomUUID()), { code: 'UNKNOWN_CHARACTER' });
  const transferred = ledger.transfer(receiver, 'transfer', id, 2, owner).item;
  assert.deepEqual(transferred, { ...original, revision: 3 });
  assert.deepEqual(second.ledger.drops(ground.level), []);
  assert.deepEqual(second.ledger.owned(receiver), []);
  assert.deepEqual(second.ledger.owned(rival), []);
  assert.deepEqual(second.ledger.owned(owner), [transferred]);
  assert.deepEqual(second.ledger.pickup(receiver, 'take', id, 1), { item: picked, replayed: true });
  assert.deepEqual(ledger.drop(owner, 'drop', id, 0, ground), { item: dropped, replayed: true });
  assert.deepEqual(ledger.grant(owner, id, stock), { item: original, replayed: true });
  assert.throws(() => ledger.drop(owner, 'drop', id, 0, { ...ground, x: 1 }), { code: 'REQUEST_CONFLICT' });
  assert.throws(() => ledger.drop(owner, 'new-drop', id, 0, ground), { code: 'ITEM_CHANGED' });
});

test('native stash locations require an explicit trusted level and container identity', (t) => {
  const { db, ledger, character } = open(t);
  const owner = character('scout');
  const id = randomUUID();
  ledger.grant(owner, id, stock);
  assert.throws(() => ledger.drop(owner, 'drop', id, 0, { ...stash, level: 'l02_garbage' }), { code: 'UNTRUSTED_STASH' });
  assert.throws(() => ledger.drop(owner, 'drop', id, 0, { ...stash, containerId: 'unknown' }), { code: 'UNTRUSTED_STASH' });
  assert.throws(() => ledger.drop(owner, 'drop', id, 0, { ...stash, ...ground }), RangeError);
  assert.deepEqual(ledger.drop(owner, 'drop', id, 0, stash).item.location, stash);
  const disabled = openInventory(db, { isStockSection: policy.isStockSection });
  assert.throws(() => disabled.pickup(owner, 'take', id, 1), { code: 'UNTRUSTED_STASH' });
  assert.deepEqual(ledger.drops(stash.level)[0].location, stash);
  assert.equal(ledger.pickup(owner, 'take', id, 1).item.owner, owner);
});

test('a failed request write rolls back ownership and grants join the enclosing world transaction', (t) => {
  const { db, world, ledger, character } = open(t);
  const owner = character('scout');
  const id = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  ledger.grant(owner, id, stock);
  world.loot.enqueue(owner, { id, ...stock });
  db.exec('ROLLBACK');
  assert.deepEqual(ledger.owned(owner), []);
  assert.deepEqual(world.loot.pending(owner), []);

  const granted = ledger.grant(owner, id, stock).item;
  db.exec(`CREATE TRIGGER reject_inventory_request BEFORE INSERT ON inventory_requests
    BEGIN SELECT RAISE(ABORT, 'simulated receipt write failure'); END;`);
  assert.throws(() => ledger.drop(owner, 'drop', id, 0, ground), /simulated receipt write failure/);
  assert.deepEqual(ledger.owned(owner), [granted]);
  assert.deepEqual(ledger.drops(ground.level), []);
  db.exec('DROP TRIGGER reject_inventory_request');
  assert.equal(ledger.drop(owner, 'drop', id, 0, ground).item.revision, 1);
});

test('reopening the world preserves current ownership and historical request results', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-inventory-reopen-'));
  const path = join(dir, 'world.sqlite');
  let owner;
  let receiver;
  let transferred;
  const id = randomUUID();
  try {
    const db = new DatabaseSync(path);
    try {
      const world = openWorld(db);
      owner = world.character('scout').id;
      receiver = world.character('guide').id;
      world.checkpoint([
        { characterId: owner, pose: { ...cordonSpawn(0), id: 'scout' } },
        { characterId: receiver, pose: { ...cordonSpawn(1), id: 'guide' } },
      ]);
      const ledger = openInventory(db, policy);
      ledger.grant(owner, id, stock);
      transferred = ledger.transfer(owner, 'send', id, 0, receiver).item;
    } finally {
      db.close();
    }
    const dbAgain = new DatabaseSync(path);
    try {
      openWorld(dbAgain);
      const ledger = openInventory(dbAgain, policy);
      assert.deepEqual(ledger.owned(receiver), [transferred]);
      assert.deepEqual(ledger.transfer(owner, 'send', id, 0, receiver), { item: transferred, replayed: true });
      assert.deepEqual(ledger.owned(owner), []);
    } finally {
      dbAgain.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('confirmed host item and delivery commit together and cannot be credited twice', t=>{
  const {db,world,character}=open(t);
  const id=character('guide');
  const item={id:randomUUID(),...stock};
  assert.equal(world.confirmLoot(id,item),'queued');
  assert.equal(world.confirmLoot(id,item),'pending');
  assert.equal(world.inventory.owned(id).length,1);
  assert.equal(world.loot.pending(id).length,1);
  db.exec("CREATE TRIGGER reject_next BEFORE INSERT ON inventory_items BEGIN SELECT RAISE(ABORT,'blocked'); END");
  assert.throws(()=>world.confirmLoot(id,{...item,id:randomUUID()}),/blocked/);
  assert.equal(world.loot.pending(id).length,1);
});
