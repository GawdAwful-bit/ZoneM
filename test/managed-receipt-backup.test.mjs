import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { backupManagedReceiptBundle, backupWorkerBundle, backupWorld, restoreManagedReceiptBundle,
  restoreWorkerBundle, restoreWorld } from '../dedicated/backup.mjs';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { attachSquadPopulation } from '../harness/squad-publication.mjs';
import { openStoryWorld } from '../src/migration.mjs';
import { openReceiptJournal, receiptClaimLine } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { openSquadSeedFence } from '../src/squad-seed-store.mjs';

const level = 'l01_escape';
const epoch = '1'.padStart(29, '0');
const worker = { level, epoch };
const boot = `${epoch}\n`;
const stamp = (char) => `zonem_${level}_${char.repeat(32)}`;

function write(root, name, data) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function fixture(t, { reply = 'positive', seal = true, trackSquads = false } = {}) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, 'zonem-managed-receipt-backup-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), temp);
    rmSync(root, { recursive: true, force: true });
  });
  const game = join(root, 'stock'), source = join(root, 'server'), host = join(source, 'worker');
  const worldPath = join(source, 'world.sqlite');
  const io = join(host, 'appdata', 'zonem'), saves = join(host, 'appdata', 'zonem_saves');
  const manifest = join(saves, `zonem-${level}.json`);
  const bundle = join(root, 'bundle'), target = join(root, 'restored');
  write(game, 'bin/AnomalyDX11.exe', 'Fixture only');
  write(game, 'db/base.db0', 'Fixture archive');
  write(game, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  write(source, 'server.cfg', 'database=world.sqlite\nsimulationGame=worker\nnativeLootReceipts=true\n' +
    (trackSquads ? 'squadTracking=true\n' : ''));
  write(source, 'accounts.json', '{"fixture":"not copied"}');
  write(host, '.zonem-host', 'Fixture provision');
  const runtime = openManagedReceiptRuntime(worldPath);
  const store = openStore(worldPath, [], true);
  const characterId = store.world.character('scout').id;
  const worldId = store.world.worldId;
  const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
  let squad, squadWorker;
  try {
    const binding = runtime.forWorker(level, host);
    assert.equal(binding.workerOptions.recoverReceipts({ dir: io, level }), true);
    assert.equal(binding.workerOptions.authorizeBoot(worker), true);
    const opened = { dir: io, receiptEpoch: epoch, child: { exitCode: 0, signalCode: null } };
    const { receiptJournal } = binding.simulationOptions(opened);
    store.world.checkpoint([{ characterId, pose: { ...cordonSpawn(0), id: 'scout' } }]);
    receiptJournal.reserve({ worker, sequence: 3, target: 'body', token: 'i-10-1', characterId, grant });
    write(io, 'worker-level.txt', `${level}\n`);
    write(io, 'worker-epoch.txt', boot);
    write(io, 'quit.txt', `save ${stamp('a')}\n`);
    write(io, 'worker-saved.txt', `${stamp('a')} marshal\n`);
    write(io, 'commands.txt', receiptClaimLine(worker, 3, 'body', 'i-10-1'));
    const result = reply === 'positive' ? `3 attempt-v1 ${epoch} body i-10-1\n3 item bandage 1 1 0\n` : '3 none\n';
    write(io, 'results.txt', result);
    const generation = (tag) => {
      const stem = stamp(tag);
      const file = (ext) => {
        const data = Buffer.from(`${stem}:${ext}`);
        write(saves, stem + ext, data);
        return { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
      };
      return { version: 1, level, stem, ...file('.scop'), companion: file('.scoc') };
    };
    write(saves, `zonem-${level}.json`, JSON.stringify({ ...generation('a'), previous: generation('b') }) + '\n');
    if (trackSquads) {
      const authority = openSquadAuthority(worldPath);
      try {
        squadWorker = authority.worker(level, host);
        squad = { id: 'a'.repeat(32), commander: 'b'.repeat(32), members: ['b', 'c', 'd'].map((part) => part.repeat(32)) };
        authority.register(squad, squadWorker);
      } finally { authority.close(); }
      write(io, 'squad-epoch.txt', boot);
    }
    if (seal) binding.sealShutdown(opened);
  } finally { try { store.close(); } finally { runtime.close(); } }
  return { root, game, source, host, worldPath, io, manifest, bundle, target, characterId, worldId, grant, squad, squadWorker };
}

const garbage = 'l02_garbage';
const copyEpoch = '2'.padStart(29, '0');
const stockSection = 'sim_default_stalker_0';

function seededFixture(t) {
  const f = fixture(t, { trackSquads: true });
  const clone = join(f.source, 'clone'), io = join(clone, 'appdata', 'zonem');
  const saves = join(clone, 'appdata', 'zonem_saves');
  const config = join(f.source, 'server.cfg');
  writeFileSync(config, readFileSync(config, 'utf8') + 'garbageGame=clone\n');
  write(clone, '.zonem-host', 'Fixture provision');
  const runtime = openManagedReceiptRuntime(f.worldPath);
  try {
    const binding = runtime.forWorker(garbage, clone);
    assert.equal(binding.workerOptions.recoverReceipts({ dir: io, level: garbage }), true);
    assert.equal(binding.workerOptions.authorizeBoot({ level: garbage, epoch: copyEpoch }), true);
    const stem = `zonem_${garbage}_${'c'.repeat(32)}`;
    function save(ext) {
      const data = Buffer.from(stem + ext);
      write(saves, stem + ext, data);
      return { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    }
    for (const [file, data] of Object.entries({ 'worker-level.txt': garbage + '\n', 'worker-epoch.txt': copyEpoch + '\n',
      'squad-epoch.txt': copyEpoch + '\n', 'quit.txt': `save ${stem}\n`, 'worker-saved.txt': `${stem} marshal\n` }))
      write(io, file, data);
    write(saves, `zonem-${garbage}.json`, JSON.stringify({ version: 1, level: garbage, stem,
      ...save('.scop'), companion: save('.scoc') }) + '\n');
    binding.sealShutdown({ dir: io, receiptEpoch: copyEpoch, child: { exitCode: 0, signalCode: null } });
  } finally { runtime.close(); }
  const authority = openSquadAuthority(f.worldPath), db = new DatabaseSync(f.worldPath);
  try {
    const cloneWorker = authority.worker(garbage, clone);
    openSquadSeedFence(db, authority, {
      branches: [f.squadWorker, cloneWorker],
      cohorts: [{ group: f.squad.id, roster: f.squad.members.map((member, index) => ({
        member, engineId: 18 + index, section: stockSection, lifetime: `e${18 + index}_1`,
      })) }],
    });
    return { ...f, cloneWorker, catalogue: db.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue };
  } finally { try { db.close(); } finally { authority.close(); } }
}

function catalogueAt(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare('SELECT catalogue FROM squad_seed_fence').get().catalogue; }
  finally { db.close(); }
}

test('managed restore retains the common-seed catalogue and fences reminted NPCs after ordinary story-world reopen', async t => {
  const f = seededFixture(t);
  await backupManagedReceiptBundle(f.source, f.bundle);
  await restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game);
  const restored = join(f.target, 'world.sqlite');
  for (const path of [f.worldPath, join(f.bundle, 'world.sqlite'), restored])
    assert.equal(catalogueAt(path), f.catalogue);
  assert.throws(() => openStoryWorld(restored), /Enable squadTracking/);
  const story = openStoryWorld(restored, { squadTracking: true });
  const workers = new Map([[level, f.squadWorker], [garbage, f.cloneWorker]]);
  const views = [];
  try {
    for (const [map, worker] of workers) {
      const root = join(f.target, 'workers', map);
      const boot = map === level ? '3'.padStart(29, '0') : '4'.padStart(29, '0');
      const pop = attachSquadPopulation({ forWorker: () => story.forWorker(map, root, boot).squadBinding },
        { ...worker, epoch: boot });
      views.push(pop);
      const proof = `${f.squad.id}:${f.squad.commander}:${f.squad.commander}:${f.squad.members.join(',')}`;
      const frame = (sequence, id, tag) => `${sequence} squad-v1 ${boot}\n` +
        `n ${id} 0 0 1 0 1 s ${stockSection} actors/model - squad=${tag}\n` +
        `n e200_1 0 0 2 0 1 s ${stockSection} actors/model - squad=-\nEND\n`;
      assert.equal(pop.ingest(frame(1, 'e18_99', '-'), 100), true);
      assert.equal(pop.get('e18_99', 100), undefined, 'a reminted, untagged seed slot must fail closed');
      assert.ok(pop.get('e200_1', 100), 'ordinary stock population remains visible');
      assert.equal(pop.ingest(frame(2, 'e18_99', proof), 200), true);
      assert.equal(Boolean(pop.get('e18_99', 200)), map === level, 'only the original world may publish this squad');
    }
  } finally {
    for (const pop of views) pop.close();
    story.close();
  }
  assert.equal(catalogueAt(restored), f.catalogue);
});

test('managed restore rejects a stripped catalogue through the world SQLite checksum', async t => {
  const f = seededFixture(t);
  await backupManagedReceiptBundle(f.source, f.bundle);
  const db = new DatabaseSync(join(f.bundle, 'world.sqlite'));
  try { db.exec('DROP TABLE squad_seed_fence'); } finally { db.close(); }
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /checksum mismatch/i);
  assert.equal(existsSync(f.target), false);
  assert.equal(catalogueAt(f.worldPath), f.catalogue);
});

test('restored story startup rejects a retained roster that no longer matches authority', async t => {
  const f = seededFixture(t);
  await backupManagedReceiptBundle(f.source, f.bundle);
  await restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game);
  const restored = join(f.target, 'world.sqlite');
  const incomplete = JSON.parse(catalogueAt(restored));
  incomplete.cohorts[0].roster.pop();
  const divergent = JSON.stringify(incomplete);
  const db = new DatabaseSync(restored);
  try { db.prepare('UPDATE squad_seed_fence SET catalogue=? WHERE slot=1').run(divergent); }
  finally { db.close(); }
  assert.throws(() => openStoryWorld(restored, { squadTracking: true }), /Common-seed roster or current owner is missing/);
  assert.equal(catalogueAt(restored), divergent);
  assert.equal(catalogueAt(join(f.bundle, 'world.sqlite')), f.catalogue);
  assert.equal(catalogueAt(f.worldPath), f.catalogue);
});

test('restored tracked workers keep the original squad world and can recover a receipt', async (t) => {
  const f = fixture(t, { trackSquads: true });
  await backupManagedReceiptBundle(f.source, f.bundle);
  const evidence = JSON.parse(readFileSync(join(f.bundle, 'bundle.json'), 'utf8'));
  assert.equal(evidence.squadWorkers[level].world, f.squadWorker.world);
  await restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game);
  const restoredPath = join(f.target, 'world.sqlite'), workerPath = join(f.target, 'workers', level);
  const authority = openSquadAuthority(restoredPath);
  const runtime = openManagedReceiptRuntime(restoredPath);
  const world = openStore(restoredPath, [], true);
  try {
    const actual = authority.worker(level, workerPath);
    assert.deepEqual(actual, f.squadWorker);
    assert.deepEqual(authority.inspect(f.squad.id), { squad: f.squad, owner: f.squadWorker, revision: 1, transfer: null });
    assert.equal(authority.revision(f.squad.id, actual), 1);
    assert.equal(readFileSync(join(workerPath, 'appdata', 'zonem', 'squad-epoch.txt'), 'utf8'), boot);
    const binding = runtime.forWorker(level, workerPath);
    assert.equal(binding.workerOptions.recoverReceipts({ dir: join(workerPath, 'appdata', 'zonem'), level,
      checkpoint: { stem: stamp('a'), marshaled: true } }), true);
    assert.deepEqual(world.world.loot.pending(f.characterId), [f.grant]);
  } finally { try { authority.close(); } finally { try { runtime.close(); } finally { world.close(); } } }
  const source = openSquadAuthority(f.worldPath);
  try { assert.deepEqual(source.worker(level, f.host), f.squadWorker); } finally { source.close(); }
  const rebound = new DatabaseSync(restoredPath, { readOnly: true });
  try {
    const rows = rebound.prepare('SELECT directory, world FROM squad_workers').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].world, f.squadWorker.world);
    assert.notEqual(rows[0].directory, evidence.squadWorkers[level].directory);
  } finally { rebound.close(); }
  assert.equal(JSON.parse(readFileSync(join(f.target, 'managed-receipts-restored.json'), 'utf8')).squadTracking, true);
});

test('tracked backup requires a one-to-one sealed binding and no unmatched owners or leases', async (t) => {
  for (const [change, pattern] of [
    ['DELETE FROM squad_workers', /Missing managed squad binding/],
    ["UPDATE squad_workers SET directory='1:2:3'", /does not match the sealed worker directory identity/],
    ["INSERT INTO squad_workers VALUES ('1:2:3','l01_escape','eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')", /extra managed squad worker binding/],
    ["UPDATE squad_authority SET owner_world='ffffffffffffffffffffffffffffffff'", /owner is outside/],
    ["UPDATE squad_authority SET owner_level='l02_garbage'", /owner is outside/],
    ["UPDATE squad_authority SET lease='pending', destination_level='l02_garbage', destination_world='other', checkpoint='pending'", /lease is still in flight/],
  ]) {
    const f = fixture(t, { trackSquads: true });
    const db = new DatabaseSync(f.worldPath);
    try { db.exec(change); } finally { db.close(); }
    await assert.rejects(backupManagedReceiptBundle(f.source, f.bundle), pattern);
    assert.equal(existsSync(f.bundle), false);
    assert.equal(existsSync(join(f.host, '.zonem-host.lock')), false);
  }
  const stale = fixture(t, { trackSquads: true });
  write(stale.io, 'squad-epoch.txt', '2'.padStart(29, '0') + '\n');
  await assert.rejects(backupManagedReceiptBundle(stale.source, stale.bundle), /tracking epoch does not match/);
  assert.equal(existsSync(stale.bundle), false);
});

test('restore rejects missing, divergent or altered squad bundle evidence before publishing', async (t) => {
  const f = fixture(t, { trackSquads: true });
  await backupManagedReceiptBundle(f.source, f.bundle);
  const manifest = JSON.parse(readFileSync(join(f.bundle, 'bundle.json'), 'utf8'));
  const missing = { ...manifest };
  delete missing.squadWorkers;
  write(f.bundle, 'bundle.json', JSON.stringify(missing));
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /requires a squad-tracked receipt bundle/);
  assert.equal(existsSync(f.target), false);
  const divergent = { ...manifest, squadWorkers: { [level]: { ...manifest.squadWorkers[level], world: 'f'.repeat(32) } } };
  write(f.bundle, 'bundle.json', JSON.stringify(divergent));
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /bundle identity does not match/);
  assert.equal(existsSync(f.target), false);
  write(f.bundle, 'bundle.json', JSON.stringify(manifest));
  write(join(f.bundle, 'workers', level, 'appdata', 'zonem'), 'squad-epoch.txt', '2'.padStart(29, '0') + '\n');
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /proof checksum mismatch/);
  assert.equal(existsSync(f.target), false);
});

test('coordinated restore preserves sealed files and binds the original identity to fresh private workers', async (t) => {
  const f = fixture(t);
  assert.equal(await backupManagedReceiptBundle(f.source, f.bundle), f.bundle);
  assert.equal(await restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), f.target);
  const destination = join(f.target, 'workers', level);
  const dir = join(destination, 'appdata', 'zonem');
  const saves = join(destination, 'appdata', 'zonem_saves');
  const worldPath = join(f.target, 'world.sqlite');
  assert.equal(existsSync(join(f.target, 'accounts.json')), false);
  assert.equal(existsSync(join(f.target, 'server.cfg')), false);
  assert.deepEqual(readFileSync(join(saves, `zonem-${level}.json`)), readFileSync(f.manifest));
  assert.ok(existsSync(join(saves, stamp('b') + '.scoc')));
  assert.deepEqual(readFileSync(join(dir, 'results.txt')), readFileSync(join(f.io, 'results.txt')));
  const restored = openManagedReceiptRuntime(worldPath);
  const world = openStore(worldPath, [], true);
  try {
    assert.equal(world.world.worldId, f.worldId);
    assert.deepEqual(world.world.loot.pending(f.characterId), []);
    const options = restored.forWorker(level, destination).workerOptions;
    const context = { dir, level, checkpoint: { stem: stamp('a'), marshaled: true } };
    assert.equal(options.recoverReceipts(context), true);
    assert.equal(options.recoverReceipts(context), true);
    assert.deepEqual(world.world.loot.pending(f.characterId), [f.grant]);
    assert.equal(options.authorizeBoot({ level, epoch: '2'.padStart(29, '0') }), true);
  } finally { try { world.close(); } finally { restored.close(); } }
  const sourceJournal = openReceiptJournal(f.worldPath + '.native-receipts.sqlite', { worldId: f.worldId });
  try { assert.equal(sourceJournal.list()[0].confirmed, false); } finally { sourceJournal.close(); }
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), { code: 'EEXIST' });
});

test('managed backup refuses active, unsealed and ambiguous workers and leaves evidence in place', async (t) => {
  const locked = fixture(t);
  const lock = join(locked.host, '.zonem-host.lock');
  writeFileSync(lock, 'Existing lock', { flag: 'wx' });
  await assert.rejects(backupManagedReceiptBundle(locked.source, locked.bundle), /worker is locked/i);
  assert.equal(readFileSync(lock, 'utf8'), 'Existing lock');
  const busy = fixture(t);
  const writer = new DatabaseSync(busy.worldPath + '.native-receipts.sqlite');
  try {
    writer.exec('BEGIN IMMEDIATE');
    await assert.rejects(backupManagedReceiptBundle(busy.source, busy.bundle), /Cannot lock/);
    assert.equal(existsSync(join(busy.host, '.zonem-host.lock')), false);
  } finally { writer.close(); }
  const unsealed = fixture(t, { seal: false });
  await assert.rejects(backupManagedReceiptBundle(unsealed.source, unsealed.bundle), /sealed worker shutdown/);
  const ambiguous = fixture(t, { reply: 'ambiguous' });
  await assert.rejects(backupManagedReceiptBundle(ambiguous.source, ambiguous.bundle), /no definitive retained claim reply/);
  assert.equal(readFileSync(join(ambiguous.io, 'results.txt'), 'utf8'), '3 none\n');
  const unbound = fixture(t);
  write(unbound.io, 'results.txt', '3 item bandage 1 1 0\n');
  await assert.rejects(backupManagedReceiptBundle(unbound.source, unbound.bundle), /no definitive retained claim reply/);
  const legacy = fixture(t);
  const journal = new DatabaseSync(legacy.worldPath + '.native-receipts.sqlite');
  try { journal.exec('UPDATE receipt_journal SET version=1; UPDATE receipt_intents SET confirmed=1'); }
  finally { journal.close(); }
  await assert.rejects(backupManagedReceiptBundle(legacy.source, legacy.bundle), /require reconciliation/);
  for (const { bundle } of [locked, busy, unsealed, ambiguous, unbound, legacy]) assert.equal(existsSync(bundle), false);
});

test('managed restore rejects corrupt proof and ordinary paths reject managed worlds or bundles', async (t) => {
  const f = fixture(t);
  await assert.rejects(backupWorld(f.source, join(f.root, 'ordinary.sqlite')), /with-managed-receipts/);
  await assert.rejects(backupWorkerBundle(f.source, f.bundle), /with-managed-receipts/);
  await backupManagedReceiptBundle(f.source, f.bundle);
  const sourceCopy = join(f.root, 'bare.sqlite');
  copyFileSync(join(f.bundle, 'world.sqlite'), sourceCopy);
  const ordinary = join(f.root, 'ordinary');
  write(ordinary, 'server.cfg', 'database=world.sqlite\n');
  openStore(join(ordinary, 'world.sqlite'), [], true).close();
  assert.equal(await backupWorld(ordinary, join(ordinary, 'snapshot.sqlite')), join(ordinary, 'snapshot.sqlite'));
  await assert.rejects(restoreWorld(ordinary, sourceCopy), /with-managed-receipts/);
  await assert.rejects(restoreWorkerBundle(ordinary, f.bundle, f.target), /with-managed-receipts/);
  write(join(f.bundle, 'workers', level, 'appdata', 'zonem'), 'worker-saved.txt', `${stamp('b')} marshal\n`);
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /proof checksum mismatch/);
  assert.equal(existsSync(f.target), false);
});
