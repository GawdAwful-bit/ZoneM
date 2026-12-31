import {randomUUID} from 'node:crypto';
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

test('durable health and recovery survive a fresh world connection',t=>{
  const file=temp(t);
  let db=new DatabaseSync(file);
  let world=openWorld(db);
  const p={...session('alpha'),characterId:world.character('alpha').id};
  world.checkpoint([p]);
  const deadline=Date.now()+20000;
  world.saveVitals(p.characterId,0.05,deadline);
  assert.throws(()=>world.saveVitals(p.characterId,NaN),/Invalid/);
  db.close();
  db=new DatabaseSync(file);
  try{
    world=openWorld(db);
    assert.deepEqual(world.vitals(world.character('alpha').id),{hp:0.05,recoverAt:deadline});
    assert.equal(world.vitals(world.character('bravo').id),undefined);
    world.saveVitals(p.characterId,0.35);
    assert.deepEqual(world.vitals(p.characterId),{hp:0.35,recoverAt:null});
  }finally{db.close()}
});

test('consumed loot cannot be restored in full, transferred or recreated by native inventory samples',t=>{
  const path=temp(t);
  const db=new DatabaseSync(path);
  try {
    const w=openWorld(db),p={...session('alpha'),characterId:w.character('alpha').id};
    w.checkpoint([p]);
    const id=p.characterId;
    const item={id:randomUUID(),section:'ammo_12x70_buck',count:2,ammo:8,condition:1};
    w.confirmLoot(id,item);
    const run=randomUUID(),mirror=w.liveInventory(id,run);
    assert.deepEqual(mirror.next(),[item]);
    w.loot.acknowledge(id,[item.id]);
    mirror.acknowledge([item.id]);
    assert.deepEqual(mirror.track(),[item.section]);
    const sample=n=>mirror.observe({[item.section]:n});
    sample(0); // Engine ownership has yet to appear.
    sample(16);
    sample(14);
    sample(14);
    sample(999);
    assert.throws(()=>w.inventory.drop(id,'drop',item.id,0,{level:'l01_escape',x:0,y:0,z:0}),/ITEM_CHANGED/);
    assert.deepEqual(w.liveInventory(id,run).next(),[]);
    assert.equal(w.confirmLoot(id,item),'acknowledged');
    const next=w.liveInventory(id,randomUUID());
    const parts=next.next();
    assert.deepEqual(parts.map(p=>p.ammo),[8,6]);
    next.acknowledge(parts.map(p=>p.id));
    assert.deepEqual(next.track(),[item.section]);
    next.observe({[item.section]:14});
    next.observe({[item.section]:0});
    assert.deepEqual(w.liveInventory(id,randomUUID()).next(),[]);
    assert.deepEqual(w.loot.pending(id),[]);
  } finally {db.close()}
});
