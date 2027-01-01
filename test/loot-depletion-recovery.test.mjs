import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';

function fixture(t) {
  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, 'zonem-loot-depletion-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), temp);
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'world.sqlite');
  return action => {
    const db = new DatabaseSync(path);
    try { return action(openWorld(db)); }
    finally { db.close(); }
  };
}

function character(world) {
  const { id } = world.character('scout');
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: 'scout' } }]);
  return id;
}

const grant = (n, section, count = 1, ammo = 0) => ({
  id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  section, count, ammo, condition: 0.625,
});

function receive(world, id, gear, page) {
  const ids = page.map(row => row.id);
  world.loot.acknowledge(id, ids);
  gear.acknowledge(ids);
}

test('split projections survive a dropped acknowledgement and the old original stays out of live delivery', t => {
  const open = fixture(t);
  const ammo = grant(1, 'ammo_11.43x23_fmj_bad', 2, 7), food = grant(2, 'bread');
  let id, split;
  open(world => {
    id = character(world);
    world.confirmLoot(id, ammo);
    world.confirmLoot(id, food);
    world.inventory.depletion.consume(id, ammo.section, 2, 'two-rounds');
    world.inventory.depletion.consume(id, food.section, 1, 'one-loaf');

    const gear = world.liveInventory(id, 'same-native-run');
    split = gear.next();
    assert.deepEqual(split.map(row => [row.count, row.ammo]), [[1, 7], [1, 5]]);
    assert.ok(split.every(row => row.id !== ammo.id && row.condition === ammo.condition));
    receive(world, id, gear, split.slice(0, 1));
    assert.deepEqual(gear.next(), split.slice(1));
  });
  open(world => {
    const gear = world.liveInventory(id, 'same-native-run');
    assert.deepEqual(gear.next(), split);
    receive(world, id, gear, split);
    assert.deepEqual(gear.next(), []);
    assert.deepEqual(world.liveInventory(id, 'same-native-run').next(), []);
    assert.deepEqual(world.loot.pending(id), [ammo, food]);
    assert.equal(world.confirmLoot(id, ammo), 'pending');
    assert.equal(world.confirmLoot(id, food), 'pending');
    assert.deepEqual(world.liveInventory(id, 'fresh-native-run').next(), split);
    const legacy = world.liveInventory(id);
    assert.deepEqual(legacy.next(), split);
    receive(world, id, legacy, split);
    assert.deepEqual(legacy.next(), []);
  });
});

test('spent and already projected history cannot starve eligible stock behind it', t => {
  const open = fixture(t), run = 'retained-run';
  let id;
  const spent = Array.from({ length: 9 }, (_, i) => grant(i + 1, 'bread'));
  const projected = Array.from({ length: 9 }, (_, i) => grant(i + 10, 'bandage'));
  const legacy = Array.from({ length: 9 }, (_, i) => grant(i + 19, 'vodka'));
  open(world => {
    id = character(world);
    for (const item of [...spent, ...projected]) world.confirmLoot(id, item);
    world.inventory.depletion.consume(id, 'bread', spent.length, 'spent-page');
    const gear = world.liveInventory(id, run);
    assert.deepEqual(gear.next(), [], 'restoration yields after one eight-lot page');
    assert.deepEqual(gear.next(), projected.slice(0, 7));
    gear.acknowledge(projected.slice(0, 7).map(row => row.id));
    assert.deepEqual(gear.next(), projected.slice(7));
    gear.acknowledge(projected.slice(7).map(row => row.id));
    for (const item of legacy) assert.equal(world.loot.enqueue(id, item), 'queued');
  });
  open(world => {
    const gear = world.liveInventory(id, run);
    assert.deepEqual(gear.next(), []);
    assert.deepEqual(gear.next(), []);
    const page = gear.next();
    assert.deepEqual(page, legacy.slice(0, 8));
    receive(world, id, gear, page);
    assert.deepEqual(gear.next(), legacy.slice(8));
    receive(world, id, gear, legacy.slice(8));
    assert.deepEqual(gear.next(), []);
    assert.deepEqual(world.loot.pending(id, 16), [...spent, ...projected].slice(0, 16));
  });
});

test('PM readiness gates FMJ before the page limit while medical and new live FMJ keep their receipt paths', t => {
  const open = fixture(t);
  open(world => {
    const id = character(world);
    const pm = world.ammunition(id), aid = world.firstAid(id);
    aid.observe(aid.initial);
    const gear = world.liveInventory(id, 'inventory-run', pm, aid);
    assert.deepEqual(gear.next(), []);

    const fmj = Array.from({ length: 9 }, (_, i) => grant(i + 1, 'ammo_9x18_fmj', 1, 1));
    const kit = grant(10, 'medkit', 1, 2), legacy = grant(11, 'vodka');
    for (const item of fmj) world.confirmLoot(id, item);
    pm.credited(100);
    world.confirmLoot(id, kit);
    aid.credited();
    world.loot.enqueue(id, legacy);
    assert.equal(pm.ready(), false);
    assert.equal(aid.ready(), false);
    assert.deepEqual(gear.next(), [kit, legacy]);
    receive(world, id, gear, [kit, legacy]);
    assert.deepEqual(gear.next(), []);

    aid.observe({ ...aid.initial, medkit: 2 });
    pm.observe({ pm: { loaded: 8, condition: 0.8, ready: true }, reserve: 41 }, 101);
    assert.equal(aid.ready(), true);
    assert.equal(pm.ready(), true);
    assert.deepEqual(world.loot.pending(id), []);
    const fresh = grant(12, 'ammo_9x18_fmj', 1, 2);
    assert.equal(world.confirmLoot(id, fresh), 'queued');
    pm.credited(200);
    assert.deepEqual(gear.next(), [fresh]);
    receive(world, id, gear, [fresh]);
    assert.deepEqual(gear.next(), []);
  });
});
