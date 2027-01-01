import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { openSquadSeedFence } from '../src/squad-seed-store.mjs';

const id = value => value.repeat(32);
const cordon = 'l01_escape', garbage = 'l02_garbage';
const section = 'sim_default_stalker_0';
const squad = { id: id('a'), commander: id('b'), members: [id('b'), id('c')] };
const proof = { group: squad.id, member: squad.commander };
const npc = { id: `e18_${'5'.repeat(53)}`, kind: 's', section };
const notTracked = { untracked: true };

function fixture(t, tracked = true) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-squad-seed-store-'));
  const path = join(root, 'world.sqlite');
  const connections = [];
  t.after(() => {
    for (const connection of connections.reverse()) connection.close();
    rmSync(root, { recursive: true, force: true });
  });
  const raw = () => {
    const db = new DatabaseSync(path);
    connections.push(db);
    return db;
  };
  const open = () => {
    const authority = openSquadAuthority(path);
    connections.push(authority);
    return authority;
  };
  if (!tracked) return { db: raw() };

  const authority = open(), db = raw();
  function provision(name) {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, '.zonem-host'), 'ZoneM host worker\n');
    return dir;
  }
  const source = authority.worker(cordon, provision('source'));
  const clone = authority.worker(garbage, provision('clone'));
  const unrelated = authority.worker(garbage, provision('unrelated'));
  authority.register(squad, source);
  const reserve = (name, parent = source, level = garbage) => authority.reserveCheckpointDestination({ root: provision(name), level,
    source: { worker: parent, generation: { stem: `zonem_${parent.level}_${id('6')}`, native: '7'.repeat(64), marshal: '8'.repeat(64) } } });
  const seed = { branches: [source, clone], cohorts: [{ group: squad.id, roster: [
    { member: squad.members[0], engineId: 18, section, lifetime: npc.id },
    { member: squad.members[1], engineId: 19, section },
  ] }] };
  return { authority, db, raw, open, source, clone, unrelated, reserve, seed };
}

const schema = db => db.prepare('SELECT name FROM sqlite_schema ORDER BY name').all();
const saved = db => db.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue;
const changed = db => db.prepare('SELECT total_changes() AS count').get().count;

test('an untracked world and a tracked world with no seed receive no table or database write', t => {
  for (const { db, authority } of [fixture(t, false), fixture(t)]) {
    const before = schema(db), writes = changed(db);
    assert.equal(openSquadSeedFence(db, authority), undefined);
    assert.deepEqual(schema(db), before);
    assert.equal(changed(db), writes);
    assert.equal(db.isTransaction, false);
  }
});

test('persists once, replays canonical data without writes, and restores against live authority', t => {
  const { db, raw, open, authority, source, clone, seed } = fixture(t);
  const fence = openSquadSeedFence(db, authority, seed);
  assert.equal(fence.permits(source, npc, proof), true);
  assert.equal(fence.permits(clone, npc, notTracked), false);
  const before = saved(db), writes = changed(db);
  const replay = structuredClone(seed);
  replay.branches.reverse();
  replay.cohorts[0].roster.reverse();
  assert.equal(openSquadSeedFence(db, authority, replay).permits(source, npc, proof), true);
  assert.equal(changed(db), writes);
  const checkpoint = '1'.repeat(64);
  const lease = authority.begin(squad.id, { source, destination: clone, expectedRevision: 1, checkpoint });
  assert.ok(lease);
  assert.equal(fence.permits(source, npc, proof), false);
  assert.ok(authority.reconcile(squad.id, lease, {
    source: { worker: source, lease, checkpoint, squad, state: 'retired' },
    destination: { worker: clone, lease, checkpoint, squad, state: 'staged' },
  }));
  const reopened = openSquadSeedFence(raw(), open());
  assert.equal(reopened.permits(source, npc, proof), false);
  assert.equal(reopened.permits(clone, npc, proof), true);
  assert.equal(saved(db), before);
});

test('validates authoritative workers and the complete roster before the first save', t => {
  const { db, authority, source, seed } = fixture(t);
  const before = schema(db);
  for (const [modify, diagnostic] of [
    [value => { value.branches[0].level = garbage; }, /not bound/],
    [value => { value.branches[0].world = id('0'); }, /not bound/],
    [value => { value.branches[0].directory = 'path'; }, /Malformed/],
    [value => { value.branches.push(source); }, /Repeated/],
    [value => { value.cohorts[0].roster.pop(); }, /roster/],
    [value => { value.cohorts[0].roster[0].member = id('4'); }, /member binding/],
  ]) {
    const invalid = structuredClone(seed);
    modify(invalid);
    assert.throws(() => openSquadSeedFence(db, authority, invalid), diagnostic);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(schema(db), before);
  }
});

test('only appends reserved descendants while preserving the seed and all worker bindings', t => {
  const { db, authority, raw, open, source, reserve, unrelated, seed } = fixture(t);
  openSquadSeedFence(db, authority, seed);
  const original = saved(db);
  const unknownRoot = reserve('unrelated-descendant', unrelated, cordon);
  for (const worker of [unrelated, unknownRoot]) {
    assert.throws(() => openSquadSeedFence(db, authority, { ...seed, branches: [...seed.branches, worker] }), /outside.*lineage/);
  }
  assert.throws(() => openSquadSeedFence(db, authority, { ...seed, branches: [source] }), /retain every/);
  const mutated = structuredClone(seed);
  mutated.cohorts[0].roster[1].engineId = 21;
  assert.throws(() => openSquadSeedFence(db, authority, mutated), /cohort cannot change/);
  assert.equal(saved(db), original);

  const receiver = reserve('receiver'), spare = reserve('spare');
  const reminted = { ...npc, id: `e18_${'9'.repeat(53)}` };
  const extended = { ...seed, branches: [...seed.branches, receiver, spare] };
  const fence = openSquadSeedFence(db, authority, extended);
  assert.equal(fence.permits(receiver, reminted, proof), false);
  assert.equal(fence.permits(unrelated, reminted, notTracked), true);
  assert.equal(openSquadSeedFence(raw(), open()).permits(spare, reminted, notTracked), false);
  assert.throws(() => openSquadSeedFence(db, authority, seed), /retain every/);
});

test('rolls back a failed extension and keeps the previously usable fence', t => {
  const { db, authority, reserve, seed, source } = fixture(t);
  openSquadSeedFence(db, authority, seed);
  const original = saved(db);
  const receiver = reserve('receiver');
  db.exec(`CREATE TABLE sentinel (value INTEGER); INSERT INTO sentinel VALUES (5);
    CREATE TRIGGER fail_squad_seed_update BEFORE UPDATE ON squad_seed_fence BEGIN
      UPDATE sentinel SET value = 6;
      SELECT RAISE(FAIL, 'injected seed update failure');
    END`);
  const extended = { ...seed, branches: [...seed.branches, receiver] };
  assert.throws(() => openSquadSeedFence(db, authority, extended), /injected seed update failure/);
  assert.equal(db.prepare('SELECT value FROM sentinel').get().value, 5);
  assert.equal(saved(db), original);
  assert.equal(db.isTransaction, false);
  assert.equal(openSquadSeedFence(db, authority).permits(source, npc, proof), true);
  db.exec('DROP TRIGGER fail_squad_seed_update');
  assert.ok(openSquadSeedFence(db, authority, extended));
});

test('rejects malformed stored data instead of restoring or replacing the fence', t => {
  const { db, authority, seed } = fixture(t);
  openSquadSeedFence(db, authority, seed);
  const original = saved(db), duplicate = JSON.parse(original);
  duplicate.branches.splice(1, 0, duplicate.branches[0]);
  const update = db.prepare('UPDATE squad_seed_fence SET catalogue = ?');
  for (const invalid of ['{', ' ' + original, JSON.stringify({ ...seed, alias: 'remote' }), JSON.stringify(duplicate)]) {
    update.run(invalid);
    assert.throws(() => openSquadSeedFence(db, authority), /stored squad seed/);
    assert.throws(() => openSquadSeedFence(db, authority, seed), /stored squad seed/);
    assert.equal(saved(db), invalid);
    assert.equal(db.isTransaction, false);
  }
  db.exec('DELETE FROM squad_seed_fence');
  assert.throws(() => openSquadSeedFence(db, authority), /Malformed stored/);
});
