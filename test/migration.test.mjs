import {stockCatalogue} from '../src/story-catalogue.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { openMigration, openStoryWorld } from '../src/migration.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { openStore } from '../src/store.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const bar = 'l05_bar';
const section = 'esc_2_12_stalker_wolf';
const wolf = { home: cordon, section, scriptStoryId: section };
const key = `story:s:${section}`;
const workerRow = (id, target = '-') => ({ id, kind: 's', section, scriptStoryId: section, target });

function memory(t, catalogue = [wolf]) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return { db, registry: openMigration(db, catalogue) };
}

test('authored home owns a story NPC even when another worker sees it first', (t) => {
  const { registry } = memory(t);
  const secondary = registry.attach(garbage);
  const home = registry.attach(cordon);
  const target = { id: 'e5_local', kind: 's', section: 'sim_default_stalker_0', target: 'e42_clone' };
  assert.deepEqual(registry.project(secondary, [workerRow('e42_clone'), target]), [{ ...target, target: '-' }]);
  const published = registry.project(home, [workerRow('e17_original'), { ...target, target: 'e17_original' }]);
  assert.deepEqual(published.map(({ id, target }) => [id, target]), [['e17_original', '-'], ['e5_local', 'e17_original']]);
  assert.equal(published[0].storyKey, key);
  assert.equal(published[0].migrationRevision, 1);
  assert.equal(registry.isCurrent(home, published[0]), true);
  assert.equal(registry.isCurrent(secondary, published[0]), false);
  assert.equal(registry.isCurrent(home, published[1]), true);
  assert.deepEqual(registry.project(home, [workerRow('e17_original'), workerRow('e19_duplicate')]), []);
  assert.deepEqual(registry.project(home, [{ ...workerRow(7), scriptStoryId: undefined }]), []);
  assert.deepEqual(registry.project(home, [{ ...workerRow(7), section: 'other' }]), []);
  const replacement = registry.attach(cordon);
  assert.equal(registry.isCurrent(home, published[0]), false);
  assert.equal(registry.isCurrent(replacement, published[0]), false);
  assert.equal(registry.isCurrent(replacement, published[1]), false);
  assert.equal(registry.project(replacement, [workerRow('e_new')])[0].migrationRevision, 1);
});

test('native and script evidence resolve only audited aliases for the expected section', (t) => {
  // Synthetic aliases exercise the representation. Stock Wolf uses the verified script ID above.
  const alias = { home: garbage, section: 'test_authored', nativeStoryId: 70000, scriptStoryId: 'test_authored' };
  const { db, registry } = memory(t, [wolf, alias]);
  const nativeKey = 'story:n:70000';
  assert.equal(registry.keyFor(alias), nativeKey);
  assert.equal(registry.keyFor({ ...alias, nativeStoryId: undefined }), nativeKey);
  assert.equal(registry.keyFor({ ...alias, scriptStoryId: undefined }), nativeKey);
  assert.equal(registry.keyFor({ ...alias, scriptStoryId: wolf.scriptStoryId }), undefined);
  assert.equal(registry.keyFor({ ...alias, nativeStoryId: 7 }), undefined);
  assert.equal(registry.keyFor({ ...alias, nativeStoryId: '70000' }), undefined);
  assert.equal(registry.keyFor({ ...alias, section: 'sim_default_stalker_0' }), undefined);
  assert.equal(registry.keyFor({ section: alias.section, id: 70000 }), undefined);
  const g = registry.attach(garbage);
  assert.deepEqual(registry.project(g, [{ ...alias, id: 'e5' }]).map(row => row.storyKey), [nativeKey]);
  assert.deepEqual(registry.project(g, [{ ...alias, id: 'e5', scriptStoryId: undefined },
    { ...alias, id: 'e6', nativeStoryId: undefined }]), []);
  const contested = { ...alias, id: 'e6', scriptStoryId: wolf.scriptStoryId };
  assert.deepEqual(registry.project(g, [{ ...alias, id: 'e5' }, contested]), []);
  assert.deepEqual(registry.project(registry.attach(cordon), [
    workerRow('e7'), { ...contested, id: 'e8', section: 'wrong_section' },
  ]), []);
  for (const invalid of [65535, 0xffffffff, -1, '70000'])
    assert.throws(() => openMigration(db, [{ ...alias, nativeStoryId: invalid }]), /Invalid or repeated/);
  assert.throws(() => openMigration(db, [alias, { ...wolf, scriptStoryId: alias.scriptStoryId }]), /Invalid or repeated/);
  assert.throws(() => openMigration(db, [wolf, { ...alias, home: cordon }]), /differs from saved world/);
});

test('transition lease fences cached rows and only the current destination can commit', (t) => {
  const { registry } = memory(t);
  const a = registry.attach(cordon), b = registry.attach(garbage), wrong = registry.attach(bar);
  const [prior] = registry.project(a, [workerRow('e1')]);
  assert.equal(registry.beginTransfer(b, key, 1, cordon), undefined);
  assert.equal(registry.beginTransfer(a, key, 1, cordon), undefined);
  const lease = registry.beginTransfer(a, key, 1, garbage);
  assert.equal(lease.destination, garbage);
  assert.equal(registry.isCurrent(a, prior), false);
  assert.deepEqual(registry.project(a, [workerRow('e1')]), []);
  assert.deepEqual(registry.project(b, [workerRow('e2')]), []);
  assert.equal(registry.beginTransfer(a, key, 2, bar), undefined);
  assert.equal(registry.commitTransfer(a, lease.id), false);
  assert.equal(registry.commitTransfer(wrong, lease.id), false);
  const next = registry.attach(garbage);
  assert.equal(registry.commitTransfer(b, lease.id), false);
  assert.equal(registry.detach(b), false);
  assert.equal(registry.cancelTransfer(next, lease.id), false);
  assert.equal(registry.commitTransfer(next, lease.id), true);
  assert.equal(registry.commitTransfer(next, lease.id), false);
  const [arrived] = registry.project(next, [workerRow('e2')]);
  assert.equal(arrived.storyKey, prior.storyKey);
  assert.equal(arrived.migrationRevision, 2);
  assert.equal(registry.revision(a, key), undefined);
  assert.equal(registry.isCurrent(next, arrived), true);
  const returnTrip = registry.beginTransfer(next, key, 2, cordon);
  assert.equal(registry.commitTransfer(a, returnTrip.id), true);
  assert.equal(registry.isCurrent(a, prior), false);
  assert.equal(registry.beginTransfer(a, key, 1, garbage), undefined);
  assert.equal(registry.revision(a, key), 3);
  assert.equal(registry.detach(a), true);
  assert.equal(registry.revision(a, key), undefined);
});

test('pending lease and committed ownership survive server restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-migration-'));
  const file = join(dir, 'world.sqlite');
  let db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let registry = openMigration(db, [wolf]);
  const oldSource = registry.attach(cordon), oldTarget = registry.attach(garbage);
  const [cached] = registry.project(oldSource, [workerRow('e_old')]);
  const lease = registry.beginTransfer(oldSource, key, cached.migrationRevision, garbage);
  db.close();

  db = new DatabaseSync(file);
  registry = openMigration(db, [wolf]);
  assert.deepEqual(registry.pending(), [{ key, owner: cordon, revision: 2, lease }]);
  assert.equal(registry.commitTransfer(oldTarget, lease.id), false);
  assert.equal(registry.cancelTransfer(oldSource, lease.id), false);
  const source = registry.attach(cordon), target = registry.attach(garbage);
  assert.equal(registry.isCurrent(source, cached), false);
  assert.equal(registry.revision(target, key), undefined);
  assert.equal(registry.cancelTransfer(source, lease.id), true);
  assert.equal(registry.isCurrent(source, cached), false);
  assert.equal(registry.commitTransfer(target, lease.id), false);
  const retry = registry.beginTransfer(source, key, 2, garbage);
  assert.equal(registry.commitTransfer(target, retry.id), true);
  db.close();

  db = new DatabaseSync(file);
  registry = openMigration(db, [wolf]);
  assert.deepEqual(registry.pending(), []);
  assert.deepEqual(registry.inspect(key), { key, owner: garbage, revision: 3, lease: null });
  assert.equal(registry.revision(registry.attach(cordon), key), undefined);
  assert.equal(registry.revision(registry.attach(garbage), key), 3);
});

test('story world shares the durable server database and reopens its stock actors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-story-world-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'world.sqlite');
  const story = openStoryWorld(file);
  try {
    const world = openStore(file, [], true);
    try {
      assert.ok(world.world.worldId);
    } finally {
      world.close();
    }
    const source = story.registry.attach(cordon);
    const destination = story.registry.attach(garbage);
    const stock = [section, 'esc_2_12_stalker_fanat', 'devushka', 'esc_smart_terrain_5_7_loner_mechanic_stalker'];
    for (const name of stock) {
      assert.equal(story.registry.keyFor({ section: name, scriptStoryId: name }), `story:s:${name}`);
      assert.equal(story.registry.revision(source, `story:s:${name}`), 1);
      assert.equal(story.registry.revision(destination, `story:s:${name}`), undefined);
    }
    const lease = story.registry.beginTransfer(source, key, 1, garbage);
    assert.equal(story.registry.commitTransfer(destination, lease.id), true);
    const audit = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(audit.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.ok(audit.prepare("SELECT value FROM world_meta WHERE key = 'world_id'").get().value);
      assert.equal(audit.prepare('SELECT count(*) AS total FROM story_ownership').get().total, stockCatalogue.length);
    } finally {
      audit.close();
    }
  } finally {
    story.close();
    story.close();
  }
  assert.throws(() => story.registry.attach(cordon), /database is closed/);
  const reopened = openStoryWorld(file);
  try {
    assert.deepEqual(reopened.registry.inspect(key), { key, owner: garbage, revision: 2, lease: null });
  } finally {
    reopened.close();
  }
  assert.throws(() => openStoryWorld(':memory:'), /durable SQLite/);
});

const pose = { id: 'alpha', level: cordon, x: 0, y: 0, z: 0, yaw: 0 };
const shot = { id: 'wpn_pm', ray: [0, 1.55, 0, 0, 0, 1] };
const blocker = 'n blocker 1 0 0 0 0 s stalker actors/model -';
const wolfFrame = (sequence, hp, z = 2) =>
  `${sequence}\nn wolf 0 0 ${z} 0 ${hp} s ${section} actors/model - story=-:${section}\n${blocker}\nEND\n`;

async function until(predicate) {
  const end = performance.now() + 2500;
  while (performance.now() < end) {
    if (predicate()) return;
    await sleep(15);
  }
  assert.fail('Expected simulation mailbox state');
}

function connectorFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-story-connector-'));
  const story = openStoryWorld(join(dir, 'world.sqlite'));
  const sim = connectSimulation(dir, cordon, { registry: story.registry });
  t.after(() => {
    sim.close();
    story.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (name, text) => writeFileSync(join(dir, name), text);
  const command = () => {
    try { return readFileSync(join(dir, 'commands.txt'), 'utf8').trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
  };
  return { ...story, sim, write, command };
}

test('connector applies durable ownership to snapshots and detaches the exact worker', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-story-workers-'));
  const file = join(dir, 'world.sqlite');
  const sourceDir = join(dir, 'cordon'), destinationDir = join(dir, 'garbage');
  mkdirSync(sourceDir);
  mkdirSync(destinationDir);
  const story = openStoryWorld(file);
  const a = connectSimulation(sourceDir, cordon, { registry: story.registry });
  const b = connectSimulation(destinationDir, garbage, { registry: story.registry });
  const unguarded = connectSimulation(destinationDir, garbage);
  t.after(() => {
    unguarded.close(); b.close(); a.close(); story.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const otherPose = { ...pose, level: garbage };
  const write = (mailbox, frame) => writeFileSync(join(mailbox, 'population-out.txt'), frame);
  write(sourceDir, wolfFrame(1, 1));
  write(destinationDir, wolfFrame(1, 1));
  await until(() => a.ready() && b.ready() && unguarded.ready());
  const ids = (sim, player) => sim.view(player, performance.now()).map(({ id }) => id);
  assert.deepEqual(ids(a, pose), ['blocker', 'wolf']);
  assert.deepEqual(ids(b, otherPose), ['blocker']);
  assert.deepEqual(ids(unguarded, otherPose), ['blocker', 'wolf']);

  const conflict = `n conflict 1 0 0 0 1 s ${section} actors/model - story=70000:${section}`;
  const witness = 'n witness 0 0 0 0 1 s stalker actors/model wolf';
  const contestedFrame = seq => wolfFrame(seq, 1).replace(blocker, `${witness}\n${conflict}`);
  write(destinationDir, contestedFrame(2));
  await until(() => ids(b, otherPose).includes('witness'));
  assert.deepEqual(ids(a, pose), ['blocker', 'wolf']);

  const lease = story.registry.beginTransfer(a.workerHandle, key, 1, garbage);
  assert.deepEqual(ids(a, pose), ['blocker']);
  assert.equal(story.registry.commitTransfer(b.workerHandle, lease.id), true);
  assert.deepEqual(ids(b, otherPose), ['witness']);
  write(destinationDir, contestedFrame(3).replace('n witness 0', 'n witness 1'));
  await until(() => b.view(otherPose, performance.now()).some(row => row.id === 'witness' && row.x === 1));
  assert.deepEqual(ids(b, otherPose), ['witness']);
  assert.equal(b.view(otherPose, performance.now())[0].target, '-');
  assert.deepEqual(story.registry.inspect(key), { key, owner: garbage, revision: 2, lease: null });
  write(destinationDir, wolfFrame(4, 1));
  await until(() => ids(b, otherPose).includes('wolf'));
  assert.deepEqual(ids(a, pose), ['blocker']);
  b.close();
  b.close();
  assert.deepEqual(ids(b, otherPose), []);
  assert.equal(story.registry.revision(b.workerHandle, key), undefined);
});

test('a queued hit cannot borrow the new revision of the same worker-local NPC', async (t) => {
  const { sim, registry, write, command } = connectorFixture(t);
  write('population-out.txt', wolfFrame(1, 1));
  await until(() => sim.ready());
  sim.loot(pose, { id: 'blocker', type: 'loot', seq: 1 }, performance.now());
  await until(() => command() === '1 inspect blocker -');
  sim.shoot(pose, shot, performance.now());

  const lease = registry.beginTransfer(sim.workerHandle, key, 1, garbage);
  assert.equal(registry.cancelTransfer(sim.workerHandle, lease.id), true);
  write('population-out.txt', wolfFrame(2, 1, 3));
  await until(() => sim.view(pose, performance.now()).some((entry) => entry.id === 'wolf' && entry.z === 3));
  sim.shoot(pose, { ...shot, id: 'wpn_ak74' }, performance.now());
  write('results.txt', '1 none\n');
  await until(() => command().startsWith('2 hit wolf '));
  assert.match(command(), /^2 hit wolf wpn_ak74 /);
});

test('a fenced queued claim and its old inspection token cannot release new native loot', async (t) => {
  const { sim, registry, write, command } = connectorFixture(t);
  const other = { ...pose, id: 'bravo' };
  const view = () => sim.inspectState(pose, performance.now(), false);
  write('population-out.txt', wolfFrame(1, 0));
  await until(() => sim.ready());
  sim.loot(pose, { id: 'wolf', type: 'loot', seq: 1 }, performance.now());
  await until(() => command() === '1 inspect wolf -');
  write('results.txt', '1 list i-old,bandage,1,0.9,0\n');
  await until(() => view()?.rows?.length);

  sim.loot(other, { id: 'blocker', type: 'loot', seq: 1 }, performance.now());
  await until(() => command() === '2 inspect blocker -');
  const claim = { id: 'wolf', type: 'claim', seq: 2, token: 'i-old' };
  sim.loot(pose, claim, performance.now());
  const lease = registry.beginTransfer(sim.workerHandle, key, 1, garbage);
  assert.equal(registry.cancelTransfer(sim.workerHandle, lease.id), true);
  write('population-out.txt', wolfFrame(2, 0, 2.5));
  await until(() => sim.view(pose, performance.now()).some((entry) => entry.id === 'wolf' && entry.z === 2.5));
  write('results.txt', '2 none\n');
  await until(() => view()?.outcome?.seq === 2);
  assert.equal(view().outcome.accepted, false);
  assert.equal(view().rows, undefined);
  assert.equal(command(), '2 inspect blocker -');

  sim.loot(pose, { ...claim, seq: 3 }, performance.now());
  assert.equal(view().outcome.accepted, false);
  sim.loot(pose, { id: 'wolf', type: 'loot', seq: 4 }, performance.now());
  await until(() => command() === '3 inspect wolf -');
  write('results.txt', '3 list i-new,bandage,1,0.9,0\n');
  await until(() => view()?.rows?.[0]?.token === 'i-new');
  sim.loot(pose, { ...claim, seq: 5, token: 'i-new' }, performance.now());
  await until(() => command() === '4 claim wolf i-new');
  // A command already written can consume loot. Settle its matched reply once.
  assert.ok(registry.beginTransfer(sim.workerHandle, key, 2, garbage));
  write('results.txt', '4 item bandage 1 0.9 0\n');
  await until(() => view()?.outcome?.seq === 5);
  assert.equal(view().outcome.accepted, true);
  assert.equal(sim.collect(pose.id)[0].section, 'bandage');
});

test('adding a verified story actor preserves native publication before audit and previous leases after it',t=>{
  const {db,registry}=memory(t);
  const trader={home:cordon,section:'esc_main_base_trader_mlr',scriptStoryId:'esc_main_base_trader_mlr'};
  const local=registry.attach(cordon);
  const evidence={id:'trader',kind:'s',section:trader.section,scriptStoryId:trader.scriptStoryId};
  const [row]=registry.project(local,[evidence]);
  assert.equal(row.id,'trader');
  assert.equal(row.storyKey,undefined);
  assert.equal(registry.isCurrent(local,row),true);
  assert.deepEqual(registry.project(local,[{...evidence,scriptStoryId:section}]),[]);
  const lease=registry.beginTransfer(local,key,1,garbage);
  const upgraded=openMigration(db,[wolf,trader]);
  assert.equal(upgraded.pending()[0].lease.id,lease.id);
  assert.equal(upgraded.project(upgraded.attach(garbage),[evidence]).length,0);
  assert.equal(upgraded.project(upgraded.attach(cordon),[evidence])[0].migrationRevision,1);
});
