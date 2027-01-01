import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

const sections = [
  'ammo_12x70_buck',
  'ammo_12x70_buck_bad',
  'ammo_12x70_buck_verybad',
  'ammo_12x70_buck_self',
  'ammo_12x76_zhekan',
  'ammo_12x76_zhekan_bad',
  'ammo_12x76_zhekan_verybad',
];

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const world = openWorld(db);
  const owner = world.character('alpha').id;
  world.checkpoint([{ characterId: owner, pose: { ...cordonSpawn(0), id: 'alpha' } }]);
  return { world, owner };
}

test('the pinned native shotgun boxes use AMMO_S and hold ten rounds', t => {
  const path = new URL('../.local/unpacker/config/configs/items/weapons/weapon_ammo.ltx', import.meta.url);
  let ltx;
  try {
    ltx = readFileSync(path, 'latin1');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('Pinned Anomaly config extraction unavailable');
    return;
  }

  const rows = new Map();
  let fields;
  for (const raw of ltx.split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    const header = /^\[([^\]]+)\]/.exec(line);
    if (header) {
      fields = Object.create(null);
      rows.set(header[1], fields);
      continue;
    }
    const setting = /^(class|box_size)\s*=\s*(\S+)$/.exec(line);
    if (fields && setting) fields[setting[1]] = setting[2];
  }
  for (const section of sections) {
    assert.equal(rows.get(section)?.class, 'AMMO_S', section);
    assert.equal(rows.get(section)?.box_size, '10', section);
  }
});

test('invalid shotgun rounds roll back both grant and receipt, and the original ID can be retried', t => {
  const { world, owner } = fixture(t);
  for (const section of sections) {
    const grant = { id: randomUUID(), section, count: 2, condition: 1 };
    for (const ammo of [0, 11, 100]) {
      assert.throws(() => world.confirmLoot(owner, { ...grant, ammo }), { code: 'INVALID_STOCK_ROUNDS' }, section);
      assert.equal(world.inventory.owned(owner).some(lot => lot.id === grant.id), false);
      assert.equal(world.loot.pending(owner).some(receipt => receipt.id === grant.id), false);
    }

    const stock = { ...grant, ammo: 10 };
    assert.equal(world.confirmLoot(owner, stock), 'queued');
    assert.equal(world.confirmLoot(owner, stock), 'pending');
    assert.deepEqual(world.loot.pending(owner).filter(row => row.id === stock.id), [stock]);
    assert.equal(world.inventory.owned(owner).filter(lot => lot.id === stock.id).length, 1);
    world.loot.acknowledge(owner, [stock.id]);
    assert.equal(world.confirmLoot(owner, stock), 'acknowledged');
  }
});

test('legitimate shotgun shell loss preserves the exact remaining rounds on cold restore', t => {
  const { world, owner } = fixture(t);
  const section = 'ammo_12x70_buck';
  const grant = { id: randomUUID(), section, count: 2, ammo: 10, condition: 1 };
  const slug = { id: randomUUID(), section: 'ammo_12x76_zhekan', count: 1, ammo: 1, condition: 1 };
  for (const item of [grant, slug]) world.confirmLoot(owner, item);
  const game = world.liveInventory(owner, randomUUID());
  const initial = game.next();
  assert.equal(initial.length, 2);
  assert.deepEqual(new Set(initial), new Set([grant, slug]));
  const ids = initial.map(row => row.id);
  world.loot.acknowledge(owner, ids);
  game.acknowledge(ids);
  assert.deepEqual(new Set(game.track()), new Set([section, slug.section]));
  game.observe({ [section]: 20, [slug.section]: 1 });
  game.observe({ [section]: 13, [slug.section]: 1 });
  game.observe({ [section]: 13, [slug.section]: 1 });
  const restored = world.liveInventory(owner, randomUUID()).next();
  assert.deepEqual(restored.filter(row => row.section === section).map(({ count, ammo }) => ({ count, ammo })),
    [{ count: 1, ammo: 10 }, { count: 1, ammo: 3 }]);
  assert.deepEqual(restored.filter(row => row.section === slug.section), [slug]);
  assert.deepEqual(world.loot.pending(owner), []);
});
