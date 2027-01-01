import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { deriveStockAmmoBoxCapacities } from '../harness/inventory-ammo-stock.mjs';
import { stockRoots } from '../harness/food-sections.mjs';
import * as inventory from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const configRoot = process.env.ZONEM_STOCK_CONFIGS ?? stockRoots.configs;

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const world = openWorld(db);
  const owner = world.character('alpha').id;
  world.checkpoint([{ characterId: owner, pose: { ...cordonSpawn(0), id: 'alpha' } }]);
  return { db, world, owner };
}

test('the ammo audit resolves includes and effective inherited fields', t => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-ammo-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    'text/eng/_game_version.xml': '<text>Anomaly 1.5.3</text>',
    'system.ltx': '#include "stock\\*.ltx"\n',
    'stock/sections.ltx': [
      '[base]', 'class = AMMO', 'box_size = 15', 'inv_grid_x = 0',
      '[ammo_first]:base', 'class = AMMO_S',
      '[ammo_child]:ammo_first', 'box_size = 6',
      '[ammo_quest]:ammo_first', 'quest_item = yes',
      '[ammo_quest_child]:ammo_quest',
      '[ammo_empty]:ammo_first', 'box_size = 0',
      '[ammo_native_other]:ammo_first', 'class = AMMO',
      '[ammo_no_grid]', 'class = AMMO_S', 'box_size = 8',
      '[ammo_high]:ammo_first', 'box_size = 101',
      '[ammo_inherit]:ammo_child',
    ].join('\n'),
    'unused.ltx': '[ammo_unused]:ammo_first',
  };
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  assert.deepEqual(deriveStockAmmoBoxCapacities(root), { ammo_child: 6, ammo_first: 15, ammo_inherit: 6 });
});

test('the packaged capacity literal matches the complete pinned stock extraction', {
  skip: !process.env.ZONEM_STOCK_CONFIGS && !existsSync(join(configRoot, 'system.ltx')) && 'local stock extraction unavailable',
}, () => {
  assert.deepEqual({ ...inventory.stockAmmoBoxCapacities }, deriveStockAmmoBoxCapacities(configRoot));
});

test('new confirmed grants reject an overfull rifle box before its receipt can become pending', t => {
  const { world, owner } = fixture(t);
  const item = { id: randomUUID(), section: 'ammo_5.45x39_fmj', count: 2, ammo: 16, condition: 1 };
  assert.throws(() => world.confirmLoot(owner, item), { code: 'INVALID_STOCK_ROUNDS' });
  assert.deepEqual(world.loot.pending(owner), []);
  assert.deepEqual(world.inventory.owned(owner), []);
  assert.equal(world.confirmLoot(owner, { ...item, ammo: 15 }), 'queued');
});

test('all packaged box ranges reject empty and overfull boxes and admit full and partial boxes', t => {
  const { world, owner } = fixture(t);
  const capacities = inventory.stockAmmoBoxCapacities;
  assert.equal(Object.keys(capacities).length, 101);
  assert.deepEqual([capacities['ammo_11.43x23_fmj'], capacities.ammo_12x76_zhekan_heli], [14, 10]);
  assert.equal(Object.hasOwn(capacities, 'ammo_12x76_dart'), false); // AMMO.
  assert.equal(Object.hasOwn(capacities, 'ammo_binoc'), false); // Zero-size proxy.

  for (const [section, capacity] of Object.entries(capacities)) {
    const lot = { id: randomUUID(), section, count: 2, condition: 1 };
    for (const ammo of [0, capacity + 1]) {
      assert.throws(() => world.confirmLoot(owner, { ...lot, ammo }), { code: 'INVALID_STOCK_ROUNDS' }, section);
      assert.deepEqual(world.loot.pending(owner), [], section);
    }
    const full = { ...lot, ammo: capacity };
    const partial = { ...lot, id: randomUUID(), ammo: 1 };
    assert.equal(world.confirmLoot(owner, full), 'queued', section);
    assert.equal(world.confirmLoot(owner, partial), 'queued', section);
    assert.deepEqual(world.loot.pending(owner), [full, partial], section);
    assert.equal(world.loot.acknowledge(owner, [full.id, partial.id]), 2);
    assert.equal(world.confirmLoot(owner, full), 'acknowledged', section);
  }
  assert.equal(world.inventory.owned(owner).length, 202);
});

test('past receipts replay exactly and valid nonammo metadata still works', t => {
  const { db, world, owner } = fixture(t);
  const before = { id: randomUUID(), section: 'ammo_5.45x39_fmj', count: 2, ammo: 16, condition: 1 };
  db.prepare(
    'INSERT INTO inventory_items (id, granted_to, owner, section, count, ammo, condition) VALUES (?,?,?,?,?,?,?)',
  ).run(before.id, owner, owner, before.section, before.count, before.ammo, before.condition);
  world.loot.enqueue(owner, before);
  assert.equal(world.confirmLoot(owner, before), 'pending');
  assert.deepEqual(world.loot.pending(owner), [before]);
  assert.throws(() => world.confirmLoot(owner, { ...before, ammo: 15 }), /conflicts/);

  const bandage = { id: randomUUID(), section: 'bandage', count: 2, ammo: 0, condition: 1 };
  const kit = { id: randomUUID(), section: 'medkit', count: 1, ammo: 2, condition: 1 };
  assert.equal(world.confirmLoot(owner, bandage), 'queued');
  assert.equal(world.confirmLoot(owner, kit), 'queued');
  assert.deepEqual(world.loot.pending(owner), [before, bandage, kit]);
});

test('depletion measures total rounds and cold restoration retains per-box counts', t => {
  const { world, owner } = fixture(t);
  const item = { id: randomUUID(), section: 'ammo_11.43x23_fmj', count: 3, ammo: 14, condition: 1 };
  world.confirmLoot(owner, item);
  const game = world.liveInventory(owner, randomUUID());
  assert.deepEqual(game.next(), [item]);
  world.loot.acknowledge(owner, [item.id]);
  game.acknowledge([item.id]);
  assert.deepEqual(game.track(), [item.section]);
  game.observe({ [item.section]: 42 });
  game.observe({ [item.section]: 33 });
  const boxes = world.liveInventory(owner, randomUUID()).next();
  assert.deepEqual(boxes.map(({ count, ammo }) => ({ count, ammo })), [{ count: 2, ammo: 14 }, { count: 1, ammo: 5 }]);
  assert.equal(boxes.reduce((sum, box) => sum + box.count * box.ammo, 0), 33);
});
