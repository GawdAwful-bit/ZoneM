import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn, indexWorld, move } from '../src/world.mjs';
import { openStore } from '../src/store.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-world4-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'world.sqlite');
}
const session = (id, slot = 0) => ({ pose: { ...cordonSpawn(slot), id }, ack: 0, credit: 2, movedAt: 0 });

test('upgrades the legacy world and saves only server-accepted positions under stable identities', (t) => {
  const path = temp(t);
  const legacy = openStore(path, []);
  legacy.close();
  const first = openStore(path, [], true);
  const world = first.world;
  const ids = ['a', 'b'];
  const people = ids.map((id, i) => ({ ...session(id, i), characterId: world.character(id).id }));
  assert.notEqual(people[0].characterId, people[1].characterId);
  world.checkpoint(people);
  const actor = people[0];
  const target = { ...actor.pose, x: actor.pose.x + 0.55 };
  assert.equal(move(actor, { ...target, seq: 1 }, 100), undefined);
  assert.equal(move(actor, { ...target, seq: 2, x: 10000 }, 200), 'TOO_FAST');
  world.checkpoint(people);
  first.close();
  const second = openStore(path, [], true);
  try {
    assert.equal(second.world.worldId, world.worldId);
    for (const p of people) {
      const { id, ...pose } = p.pose;
      assert.deepEqual(second.world.character(id), { id: p.characterId, spawn: pose });
    }
  } finally {
    second.close();
  }
});

test('new worlds omit the retired table and character checkpoints preserve legacy data', (t) => {
  const db = new DatabaseSync(temp(t));
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='world_items'");
    openWorld(db);
    assert.equal(schema.get(), undefined);
    db.exec(`
      CREATE TABLE world_items (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, owner TEXT,
        x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL, return_at INTEGER
      );
      INSERT INTO world_items VALUES ('case', 7, 'one', 1, 2, 3, 100);
    `);
    const originalSchema = schema.get();
    const originalRows = db.prepare('SELECT * FROM world_items').all();
    const world = openWorld(db);
    const person = session('one');
    person.characterId = world.character('one').id;
    world.checkpoint([person]);
    assert.equal(world.character('one').id, person.characterId);
    assert.deepEqual(schema.get(), originalSchema);
    assert.deepEqual(db.prepare('SELECT * FROM world_items').all(), originalRows);
  } finally {
    db.close();
  }
});

test('clock advances through empty periods and restarts, geometry and flags guard movement', (t) => {
  const path = temp(t);
  const first = openStore(path, [], true);
  const future = Date.now() + 86400000;
  const clock = first.world.clock(future);
  assert.notEqual(clock.minute, first.world.clock(future + 10000).minute);
  first.close();
  const second = openStore(path, [], true);
  assert.deepEqual(second.world.clock(future), clock);
  const a = session('a');
  const update = { ...a.pose, seq: 1, x: a.pose.x + 0.1, flags: 7 };
  const blocked = { allows: () => false };
  assert.equal(move(a, update, 100, blocked), 'OBSTRUCTED');
  assert.equal(a.ack, 0);
  assert.equal(move(a, { ...update, flags: 8 }, 100), 'INVALID_FLAGS');
  assert.equal(move(a, update, 100), undefined);
  assert.equal(a.pose.flags, 7);
  second.close();
});

test('visibility settings honor near, far, cross-cell and nearest limits', () => {
  const a = session('a'),
    b = session('b'),
    c = session('c');
  b.pose = { ...b.pose, x: a.pose.x + 21 };
  c.pose = { ...c.pose, x: a.pose.x - 2 };
  const visible = (radius, count) => indexWorld([a, b, c], radius, count)(a.pose).map((p) => p.id);
  assert.deepEqual(visible(20, 3), ['a', 'c']);
  assert.deepEqual(visible(25, 1), ['a', 'c']);
  assert.deepEqual(visible(25, 2), ['a', 'c', 'b']);
});
