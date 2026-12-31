import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crashWriter, openRecoveryWorld, takeGround } from '../harness/transfer-recovery.mjs';
import { cordonSpawn } from '../src/world.mjs';

const spawn = cordonSpawn(0);
const stock = { section: 'ammo_12x76_slug', count: 2, ammo: 6, condition: 0.875 };
const rounds = (rows) => rows.reduce((total, { count, ammo }) => total + count * ammo, 0);

function withWorld(path, work) {
  const { db, world } = openRecoveryWorld(path);
  try {
    return work(world, db);
  } finally {
    db.close();
  }
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-transfer-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(dir, 'world.sqlite');
  const ids = withWorld(path, (world) => {
    const players = ['scout', 'alpha', 'bravo'].map((id) => ({
      characterId: world.character(id).id,
      pose: { ...spawn, id },
    }));
    world.checkpoint(players);
    for (const { characterId } of players) world.loadouts.get(characterId);
    return Object.fromEntries(players.map(({ pose, characterId }) => [pose.id, characterId]));
  });
  return {
    path,
    ...ids,
    write(operation, args, { committed = true, inspect } = {}) {
      return crashWriter({ path, operation, args, committed }, { signal: t.signal, inspect });
    },
  };
}

test('an interrupted contested FMJ pickup leaves no credit, and the replacement winner is credited once',
  { timeout: 15000 }, async (t) => {
    const { path, scout, alpha, bravo, write } = fixture(t);
    const { yaw, ...location } = spawn;
    const drop = { ...location, id: randomUUID().replaceAll('-', ''), owner: 'scout', source: 'native-42', count: 7 };
    const original = withWorld(path, (world) => {
      const reserve = world.loadouts.get(scout);
      // The scene records the source actor's observed ammunition decrease
      // before placing the drop. Seed that accepted change for this fixture.
      const debit = world.loadouts.observe(scout, { ...reserve, reserve: reserve.reserve - drop.count });
      assert.equal(debit.reserve, reserve.reserve - drop.count);
      world.ground.place(drop);
      return reserve;
    });

    const observer = openRecoveryWorld(path);
    try {
      await write('ground-take', [alpha, drop.id], {
        committed: false,
        inspect(claimed) {
          assert.deepEqual(claimed, drop);
          assert.deepEqual(observer.world.ground.list(), [drop]);
          assert.deepEqual(observer.world.loadouts.get(alpha), original);
          assert.throws(() => takeGround(observer.world, bravo, drop.id),
            (error) => (error.errcode & 255) === 5);
        },
      });
    } finally {
      observer.db.close();
    }

    withWorld(path, (world) => {
      assert.deepEqual(world.ground.list(), [drop]);
      assert.deepEqual(world.loadouts.get(alpha), original);
    });
    assert.deepEqual(await write('ground-take', [bravo, drop.id]), drop);

    withWorld(path, (world, db) => {
      assert.deepEqual(world.ground.list(), []);
      assert.equal(takeGround(world, alpha, drop.id), undefined);
      assert.equal(takeGround(world, bravo, drop.id), undefined);
      assert.deepEqual(world.loadouts.get(alpha), original);
      assert.equal(world.loadouts.get(bravo).reserve, original.reserve + drop.count);
      assert.equal(world.loadouts.get(scout).reserve, original.reserve - drop.count);
      const credits = db.prepare("SELECT id, character_id, count FROM pm_loadout_credits WHERE source = 'drop'").all();
      assert.deepEqual(credits.map((row) => ({ ...row })), [{ id: drop.id, character_id: bravo, count: drop.count }]);
    });
  });

test('contested ledger pickup and interrupted direct transfer preserve ownership and replay their own revisions',
  { timeout: 15000 }, async (t) => {
    const { path, scout, alpha, bravo, write } = fixture(t);
    const id = randomUUID();
    const { yaw, ...location } = spawn;
    const dropped = withWorld(path, (world) => {
      assert.equal(world.confirmLoot(scout, { id, ...stock }), 'queued');
      assert.equal(world.loot.acknowledge(scout, [id]), 1);
      return world.inventory.drop(scout, 'drop', id, 0, location).item;
    });
    const claim = [alpha, 'claim', id, dropped.revision];
    const picked = await write('inventory-pickup', claim);
    assert.deepEqual(picked, {
      item: { ...dropped, owner: alpha, revision: dropped.revision + 1, location: null },
      replayed: false,
    });
    withWorld(path, ({ inventory }) => {
      assert.throws(() => inventory.pickup(bravo, 'claim', id, dropped.revision), { code: 'ITEM_CHANGED' });
      assert.deepEqual(inventory.pickup(...claim), { ...picked, replayed: true });
    });

    const transfer = [alpha, 'transfer', id, picked.item.revision, bravo];
    const moved = { item: { ...picked.item, owner: bravo, revision: picked.item.revision + 1 }, replayed: false };
    assert.deepEqual(await write('inventory-transfer', transfer, { committed: false }), moved);
    withWorld(path, ({ inventory }) => {
      assert.deepEqual(inventory.owned(alpha), [picked.item]);
      assert.deepEqual(inventory.owned(bravo), []);
    });
    assert.deepEqual(await write('inventory-transfer', transfer), moved);
    withWorld(path, ({ inventory }, db) => {
      assert.deepEqual(inventory.transfer(...transfer), { ...moved, replayed: true });
      assert.throws(() => inventory.transfer(alpha, 'transfer', id, picked.item.revision, scout),
        { code: 'REQUEST_CONFLICT' });
      assert.deepEqual(inventory.pickup(...claim), { ...picked, replayed: true });
      for (const actor of [scout, alpha]) assert.deepEqual(inventory.owned(actor), []);
      assert.deepEqual(inventory.owned(bravo), [moved.item]);
      assert.deepEqual(inventory.drops(spawn.level), []);
      assert.equal(db.prepare('SELECT count(*) AS total FROM inventory_requests').get().total, 3);
    });
  });

test('a committed loot receipt stays with its claimant and consumed rounds stay spent after restart',
  { timeout: 15000 }, async (t) => {
    const { path, alpha, bravo, write } = fixture(t);
    const grant = { id: randomUUID(), ...stock };
    assert.equal(await write('confirm-loot', [alpha, grant]), 'queued');
    withWorld(path, (world) => {
      assert.deepEqual(world.loot.pending(alpha), [grant]);
      assert.deepEqual(world.loot.pending(bravo), []);
      assert.throws(() => world.confirmLoot(bravo, grant), /conflicts with a previous grant/);
      assert.equal(world.loot.acknowledge(bravo, [grant.id]), 0);
      assert.equal(world.confirmLoot(alpha, grant), 'pending');
      assert.equal(world.loot.acknowledge(alpha, [grant.id, grant.id]), 1);
    });

    const spend = [alpha, stock.section, 3, 'use-three'];
    const expected = {
      section: stock.section, units: 3, allocations: [{ id: grant.id, units: 3 }], replayed: false,
    };
    assert.deepEqual(await write('consume', spend, { committed: false }), expected);
    withWorld(path, (world) => {
      assert.deepEqual(world.liveInventory(alpha, randomUUID()).next(), [grant]);
      assert.equal(world.inventory.depletion.hasConsumption(grant.id), false);
    });
    assert.deepEqual(await write('consume', spend), expected);

    withWorld(path, (world, db) => {
      assert.deepEqual(world.loot.pending(alpha), []);
      assert.equal(world.confirmLoot(alpha, grant), 'acknowledged');
      assert.equal(world.loot.acknowledge(alpha, [grant.id]), 0);
      assert.deepEqual(world.inventory.depletion.consume(...spend), { ...expected, replayed: true });
      assert.throws(() => world.inventory.depletion.consume(alpha, stock.section, 4, 'use-three'),
        { code: 'REQUEST_CONFLICT' });
      assert.throws(() => world.inventory.depletion.consume(alpha, stock.section, 10, 'overdraw'),
        { code: 'INSUFFICIENT_UNITS' });
      assert.throws(() => world.inventory.transfer(alpha, 'move-spent', grant.id, 0, bravo),
        { code: 'ITEM_CHANGED' });
      const projection = world.liveInventory(alpha, randomUUID()).next();
      assert.equal(rounds(projection), 9);
      assert.deepEqual(projection.map(({ count, ammo }) => ({ count, ammo })),
        [{ count: 1, ammo: 6 }, { count: 1, ammo: 3 }]);
      assert.equal(new Set(projection.map(({ id }) => id)).size, 2);
      assert(!projection.some(({ id }) => id === grant.id));
      assert.deepEqual(world.liveInventory(alpha, randomUUID()).next(), projection);
      assert.deepEqual(world.liveInventory(bravo, randomUUID()).next(), []);
      assert.equal(db.prepare('SELECT count(*) AS total FROM inventory_requests').get().total, 1);
    });

    assert.deepEqual(await write('observe-stock', [alpha, stock.section, 9, 8]), [stock.section]);
    withWorld(path, (world, db) => {
      const inventory = world.liveInventory(alpha, randomUUID());
      const projected = inventory.next();
      assert.equal(rounds(projected), 8);
      inventory.acknowledge(projected.map(({ id }) => id));
      assert.deepEqual(inventory.track(), [stock.section]);
      inventory.observe({ [stock.section]: 8 });
      inventory.observe({ [stock.section]: 8 });
      assert.equal(rounds(world.liveInventory(alpha, randomUUID()).next()), 8);
      assert.equal(db.prepare('SELECT count(*) AS total FROM inventory_requests').get().total, 2);
    });
  });
