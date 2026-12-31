import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupWorkerBundle, backupWorld, restoreWorkerBundle, restoreWorld } from '../dedicated/backup.mjs';
import { surfaceLevels } from '../dedicated/server.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const script = fileURLToPath(new URL('../dedicated/backup.mjs', import.meta.url));

async function fixture(t, { legacy = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-world-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, 'custom data', 'campaign.db');
  mkdirSync(dirname(database));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => listener.close());
  const cfg = `database=custom data/campaign.db\naccounts=custom-accounts.json\nport=${listener.address().port}\n`;
  writeFileSync(join(directory, 'server.cfg'), cfg);
  writeFileSync(join(directory, 'custom-accounts.json'), '{"fake":"test credential"}\n');
  const world = new DatabaseSync(database);
  world.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE receipts (
      player TEXT, request TEXT, payload TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(player, request)
    );
    CREATE TABLE balances (player_id TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance >= 0));
    INSERT INTO receipts VALUES ('stalker', 'r1', 'original', 'result');
    INSERT INTO balances VALUES ('stalker', 44);
  `);
  if (!legacy) {
    world.exec(`
      CREATE TABLE characters (
        player TEXT PRIMARY KEY, character_id TEXT UNIQUE NOT NULL,
        level TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL, yaw REAL NOT NULL,
        updated INTEGER NOT NULL
      );
      CREATE TABLE world_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO characters VALUES ('stalker', 'character-1', 'l01_escape', 100, 0, 0, 0, 1);
      INSERT INTO world_meta VALUES ('time', 'day'), ('world_id', '1234567890abcdef1234567890abcdef'), ('schema', '1');
    `);
  }
  return { directory, database, listener, cfg, world };
}

function read(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Object.values(db.prepare(sql).get())[0];
  } finally {
    db.close();
  }
}

function close(listener) {
  return new Promise((resolve) => listener.close(resolve));
}

function workerFixture(directory, level, { companion = true, root = join(directory, 'game ' + level),
  unused = false, emptySaves = false } = {}) {
  const saves = join(root, 'appdata', 'zonem_saves');
  const stem = `zonem_${level}_0123456789abcdef0123456789abcdef`;
  const writeSave = (ext, text) => {
    writeFileSync(join(saves, stem + ext), text);
    return { size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
  };
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, '.zonem-host'), 'ZoneM host worker\n');
  if (!unused || emptySaves) mkdirSync(saves, { recursive: true });
  if (unused) return { root, saves, stem, level };
  writeFileSync(join(root, 'private.txt'), 'Do not include');
  writeFileSync(join(saves, 'abandoned.scop'), 'Do not include');
  const committed = { version: 1, level, stem, ...writeSave('.scop', 'native state'),
    companion: companion ? writeSave('.scoc', 'script state') : null };
  writeFileSync(join(saves, `zonem-${level}.json`), JSON.stringify(committed));
  return { root, saves, stem, committed, level };
}

const workerPath = (bundle, level) => join(bundle, 'workers', level, 'appdata', 'zonem_saves');

function runBundleCli(directory, args) {
  const cli = join(directory, 'backup.mjs');
  if (!existsSync(cli)) {
    copyFileSync(script, cli);
    const server = new URL('../dedicated/server.mjs', import.meta.url).href;
    writeFileSync(join(directory, 'server.mjs'), `export { loadConfig, surfaceLevels } from ${JSON.stringify(server)};\n`);
  }
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('stopped worker bundle captures committed saves and restores only into a new folder', async (t) => {
  const { directory, database, listener, cfg, world } = await fixture(t);
  world.close();
  const cordon = workerFixture(directory, 'l01_escape');
  const garbage = workerFixture(directory, 'l02_garbage', { companion: false });
  const configured = cfg + `simulationGame=${cordon.root}\ngarbageGame=${garbage.root}\n`;
  writeFileSync(join(directory, 'server.cfg'), configured);
  const bundle = join(directory, 'bundle folder');
  const restored = join(directory, 'restored folder');
  await assert.rejects(backupWorkerBundle(directory, bundle), /Stop the dedicated server/);
  await close(listener);

  const lock = join(garbage.root, '.zonem-host.lock');
  writeFileSync(lock, 'Running worker');
  await assert.rejects(backupWorkerBundle(directory, bundle), /Worker lock already exists/);
  assert.equal(readFileSync(lock, 'utf8'), 'Running worker');
  assert.ok(!existsSync(join(cordon.root, '.zonem-host.lock')));
  assert.ok(!existsSync(bundle));
  rmSync(lock);
  assert.match(runBundleCli(directory, ['backup', '--with-worker-saves', bundle]), /World and worker saves backed up/);
  assert.deepEqual(readdirSync(bundle).sort(), ['bundle.json', 'workers', 'world.sqlite']);
  const changed = new DatabaseSync(database);
  changed.exec('UPDATE characters SET x = 216');
  changed.close();
  assert.match(runBundleCli(directory, ['restore', '--with-worker-saves', bundle, restored]), /World and worker saves restored/);
  assert.equal(read(join(restored, 'world.sqlite'), 'SELECT x FROM characters'), 100);
  assert.equal(read(database, 'SELECT x FROM characters'), 216);
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), configured);
  assert.equal(readFileSync(join(directory, 'custom-accounts.json'), 'utf8'), '{"fake":"test credential"}\n');
  for (const worker of [cordon, garbage]) {
    const path = workerPath(restored, worker.level);
    const files = [worker.stem + '.scop', `zonem-${worker.level}.json`];
    if (worker.committed.companion) files.push(worker.stem + '.scoc');
    assert.deepEqual(readdirSync(path).sort(), files.sort());
    assert.equal(readFileSync(join(path, worker.stem + '.scop'), 'utf8'), 'native state');
    assert.deepEqual(JSON.parse(readFileSync(join(path, `zonem-${worker.level}.json`), 'utf8')), worker.committed);
    assert.equal(readFileSync(join(worker.root, 'private.txt'), 'utf8'), 'Do not include');
    assert.ok(!existsSync(join(worker.root, '.zonem-host.lock')));
  }
  assert.equal(readFileSync(join(workerPath(restored, cordon.level), cordon.stem + '.scoc'), 'utf8'), 'script state');
  await assert.rejects(restoreWorkerBundle(directory, bundle, restored), { code: 'EEXIST' });
  await assert.rejects(restoreWorkerBundle(directory, bundle, join(bundle, 'nested')), /outside/);
  await assert.rejects(restoreWorkerBundle(directory, bundle, join(cordon.root, 'nested')), /outside/);
});

test('bounded-map bundles use the full surface catalogue and report only unused optional maps', async (t) => {
  const { directory, listener, cfg, world } = await fixture(t);
  world.close();
  await close(listener);
  const named = {
    l01_escape: 'simulationGame', l02_garbage: 'garbageGame',
    l03_agroprom: 'agropromGame', k01_darkscape: 'darkscapeGame',
  };
  const omitted = ['l03_agroprom', 'l12_stancia_2'];
  const workerRoot = join(directory, 'surface workers');
  const workers = new Map(surfaceLevels.map((level) => [level, workerFixture(directory, level, {
    ...(Object.hasOwn(named, level) ? {} : { root: join(workerRoot, level) }),
    unused: omitted.includes(level),
    emptySaves: level === 'l12_stancia_2',
  })]));
  writeFileSync(join(directory, 'server.cfg'), cfg + [
    ...Object.entries(named).map(([level, key]) => `${key}=${workers.get(level).root}`),
    `workerRoot=${workerRoot}`,
    `additionalMaps=${surfaceLevels.filter((level) => !Object.hasOwn(named, level)).join(',')}`,
  ].join('\n') + '\n');

  const bundle = join(directory, 'surface bundle');
  const restored = join(directory, 'surface recovery');
  const manifestPath = join(bundle, 'bundle.json');
  assert.match(runBundleCli(directory, ['backup', '--with-worker-saves', bundle]),
    /No committed save for unused maps: l03_agroprom, l12_stancia_2/);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(manifest.omittedWorkers, omitted);
  assert.deepEqual(Object.keys(manifest.workers).sort(), surfaceLevels.filter((level) => !omitted.includes(level)).sort());
  assert.match(runBundleCli(directory, ['restore', '--with-worker-saves', bundle, restored]),
    /No committed save for unused maps: l03_agroprom, l12_stancia_2/);
  assert.deepEqual(JSON.parse(readFileSync(join(restored, 'bundle.json'), 'utf8')), manifest);
  for (const level of surfaceLevels) {
    assert.equal(existsSync(workerPath(restored, level)), !omitted.includes(level), level);
    assert.ok(!existsSync(join(workers.get(level).root, '.zonem-host.lock')), level);
  }
  assert.equal(readFileSync(join(workerPath(restored, 'y04_pole'), workers.get('y04_pole').stem + '.scoc'), 'utf8'),
    'script state');

  for (const invalid of ['l04u_labx18', 'l01_escape', 'y04_pole', 'l03_agroprom']) {
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, omittedWorkers: [...omitted, invalid] }));
    const badRestore = join(directory, 'invalid review');
    await assert.rejects(restoreWorkerBundle(directory, bundle, badRestore), /Invalid worker bundle manifest/);
    assert.ok(!existsSync(badRestore));
  }
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(workerPath(bundle, omitted[0]), { recursive: true });
  await assert.rejects(restoreWorkerBundle(directory, bundle, join(directory, 'invalid review')),
    /files for a map marked as omitted/);
});

test('a missing additional save is an error when the worker shows evidence of startup or persistence', async (t) => {
  const { directory, listener, cfg, world } = await fixture(t);
  world.close();
  await close(listener);
  const cordon = workerFixture(directory, 'l01_escape');
  const workerRoot = join(directory, 'workers');
  const extra = workerFixture(directory, 'k00_marsh', {
    root: join(workerRoot, 'k00_marsh'), unused: true, emptySaves: true,
  });
  writeFileSync(join(directory, 'server.cfg'),
    cfg + `simulationGame=${cordon.root}\nworkerRoot=${workerRoot}\nadditionalMaps=k00_marsh\n`);
  const bundle = join(directory, 'bundle');
  const extraLock = join(extra.root, '.zonem-host.lock');
  writeFileSync(extraLock, 'Running worker');
  await assert.rejects(backupWorkerBundle(directory, bundle), /Worker lock already exists/);
  rmSync(extraLock);

  const mailbox = join(extra.root, 'appdata', 'zonem', 'worker-level.txt');
  mkdirSync(dirname(mailbox));
  const manifest = join(extra.saves, 'zonem-k00_marsh.json');
  const journal = join(extra.saves, '.zonem-k00_marsh-cleanup.json');
  const native = join(extra.saves, extra.stem + '.scop');
  for (const [path, expected] of [
    [manifest, /Invalid manifest/],
    [mailbox, /Missing committed worker save manifest for k00_marsh/],
    [journal, /Missing committed worker save manifest for k00_marsh/],
    [native, /Missing committed worker save manifest for k00_marsh/],
  ]) {
    writeFileSync(path, 'broken or incomplete state');
    await assert.rejects(backupWorkerBundle(directory, bundle), expected);
    assert.ok(!existsSync(bundle));
    assert.ok(!existsSync(extraLock));
    rmSync(path);
  }
  rmSync(join(cordon.saves, 'zonem-l01_escape.json'));
  await assert.rejects(backupWorkerBundle(directory, bundle), /Missing or invalid manifest/);
  assert.ok(!existsSync(bundle));
});

test('worker bundles reject missing or tampered files and generations swapped between snapshots', async (t) => {
  const { directory, listener, cfg, world } = await fixture(t);
  world.close();
  await close(listener);
  const worker = workerFixture(directory, 'l01_escape');
  writeFileSync(join(directory, 'server.cfg'), cfg + `simulationGame=${worker.root}\n`);
  const bundle = join(directory, 'bundle');
  const target = join(directory, 'restore');
  const sourceCompanion = join(worker.saves, worker.stem + '.scoc');
  const companion = join(workerPath(bundle, worker.level), worker.stem + '.scoc');
  rmSync(sourceCompanion);
  await assert.rejects(backupWorkerBundle(directory, bundle), /Missing file/);
  assert.ok(!existsSync(bundle));
  writeFileSync(sourceCompanion, 'script state');
  await backupWorkerBundle(directory, bundle);

  writeFileSync(companion, 'script fake!');
  await assert.rejects(restoreWorkerBundle(directory, bundle, target), /checksum mismatch/);
  assert.ok(!existsSync(target));
  writeFileSync(companion, 'script state');
  const manifest = join(workerPath(bundle, worker.level), `zonem-${worker.level}.json`);
  const original = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, original.replace('0123456789abcdef0123456789abcdef', '1123456789abcdef0123456789abcdef'));
  await assert.rejects(restoreWorkerBundle(directory, bundle, target), /checksum mismatch/);
  assert.ok(!existsSync(target));
  writeFileSync(manifest, original);
  const snapshot = join(bundle, 'world.sqlite');
  const altered = new DatabaseSync(snapshot);
  altered.exec('UPDATE characters SET x = 43');
  altered.close();
  await assert.rejects(restoreWorkerBundle(directory, bundle, target), /checksum mismatch/);
  assert.ok(!existsSync(target));
});

test('recover committed character positions after a crash and restore both populated snapshots', async (t) => {
  const { directory, database, listener, world: legacy } = await fixture(t, { legacy: true });
  legacy.close();
  const store = openStore(database, [], true);
  const { world } = store;
  const players = ['alpha', 'bravo'].map((id, slot) => ({
    characterId: world.character(id).id,
    pose: { ...cordonSpawn(slot), id },
  }));
  const initialX = players.map(({ pose }) => pose.x);
  let snapshot;
  try {
    world.checkpoint(players);
    snapshot = await backupWorld(directory);
    players[0].pose = { ...players[0].pose, x: initialX[0] + 0.5 };
    world.checkpoint(players);
  } finally {
    store.close();
  }

  // Terminate a separate writer with a committed pose and an unfinished transaction.
  const crash = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL; UPDATE characters SET x=x+1 WHERE player='bravo';");
    db.exec("BEGIN IMMEDIATE; DELETE FROM characters; DELETE FROM receipts;");
    process.exit(23);
  `, database], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(crash.error);
  assert.equal(crash.status, 23, crash.stderr);
  assert.ok(existsSync(database + '-wal'));

  function verify(expectedX) {
    const recovered = openStore(database, [], true);
    try {
      assert.equal(read(database, 'SELECT count(*) FROM characters'), players.length);
      assert.equal(read(database, 'SELECT balance FROM balances'), 44);
      assert.equal(read(database, "SELECT payload FROM receipts WHERE player='stalker' AND request='r1'"), 'original');
      assert.equal(recovered.world.worldId, world.worldId);
      for (const [index, { pose: { id, ...spawn }, characterId }] of players.entries()) {
        assert.deepEqual(recovered.world.character(id), {
          id: characterId,
          spawn: { ...spawn, x: expectedX[index] },
        });
      }
    } finally {
      recovered.close();
    }
  }
  const recoveredX = [initialX[0] + 0.5, initialX[1] + 1];
  verify(recoveredX);
  await close(listener);
  const { safetyBackup } = await restoreWorld(directory, snapshot);
  verify(initialX);
  await restoreWorld(directory, safetyBackup);
  verify(recoveredX);
});

test('online backup includes committed WAL data and publishes a standalone snapshot', async (t) => {
  const { directory, database, world } = await fixture(t);
  try {
    world.exec("UPDATE characters SET x = 81; BEGIN; UPDATE characters SET x = 5");
    assert.ok(existsSync(database + '-wal'));
    const path = await backupWorld(directory);
    assert.match(path, /world-backup-.*\.sqlite$/);
    assert.equal(read(path, 'SELECT x FROM characters'), 81);
    assert.equal(read(path, "SELECT value FROM world_meta WHERE key = 'time'"), 'day');
    assert.equal(read(path, 'SELECT payload FROM receipts'), 'original');
    assert.equal(read(path, 'PRAGMA journal_mode'), 'delete');
    for (const suffix of ['-wal', '-shm', '-journal']) assert.ok(!existsSync(path + suffix));
    await assert.rejects(backupWorld(directory, path), /already exists/);
    await assert.rejects(backupWorld(directory, database + '-wal'), /separate/);
    assert.equal(read(path, 'SELECT x FROM characters'), 81);
  } finally {
    world.close();
  }
});

test('restore refuses an occupied listener and a locked database, then saves the current world', async (t) => {
  const { directory, database, listener, cfg, world } = await fixture(t);
  let path;
  try {
    path = await backupWorld(directory);
    world.exec(`
      UPDATE characters SET x = 72;
      UPDATE world_meta SET value = 'night' WHERE key = 'time';
      UPDATE receipts SET payload = 'later';
    `);
    await assert.rejects(restoreWorld(directory, path), /Stop the dedicated server/);
    await close(listener);
    await assert.rejects(restoreWorld(directory, path), /Cannot lock the current database/);
    assert.equal(read(database, 'SELECT x FROM characters'), 72);
    assert.equal(readdirSync(join(directory, 'backups')).length, 1);
  } finally {
    world.close();
  }

  const result = await restoreWorld(directory, path);
  assert.equal(result.database, database);
  assert.match(result.safetyBackup, /world-before-restore-.*\.sqlite$/);
  assert.equal(read(result.safetyBackup, 'SELECT x FROM characters'), 72);
  assert.equal(read(result.safetyBackup, "SELECT value FROM world_meta WHERE key = 'time'"), 'night');
  assert.equal(read(result.safetyBackup, 'SELECT payload FROM receipts'), 'later');
  assert.equal(read(database, 'SELECT x FROM characters'), 100);
  assert.equal(read(database, "SELECT value FROM world_meta WHERE key = 'time'"), 'day');
  assert.equal(read(database, 'SELECT payload FROM receipts'), 'original');
  assert.equal(readFileSync(join(directory, 'server.cfg'), 'utf8'), cfg);
  assert.equal(readFileSync(join(directory, 'custom-accounts.json'), 'utf8'), '{"fake":"test credential"}\n');
  assert.ok(!existsSync(database + '.restore-lock'));

  await restoreWorld(directory, result.safetyBackup);
  assert.equal(read(database, 'SELECT x FROM characters'), 72);
});

test('restore rejects foreign, invalid and same-world input without replacing the current world', async (t) => {
  const { directory, database, listener, world } = await fixture(t);
  world.close();
  await close(listener);
  const unrelated = join(directory, 'unrelated.sqlite');
  const db = new DatabaseSync(unrelated);
  db.exec('CREATE TABLE characters (name); CREATE TABLE world_meta (name)');
  db.close();
  const invalid = join(directory, 'invalid.sqlite');
  writeFileSync(invalid, 'This file is not SQLite');
  const path = await backupWorld(directory);
  await assert.rejects(restoreWorld(directory, unrelated), /ZoneM world schema/);
  await assert.rejects(restoreWorld(directory, invalid), /not a database/);
  await assert.rejects(restoreWorld(directory, database), /separate/);
  writeFileSync(path + '-wal', '');
  await assert.rejects(restoreWorld(directory, path), /sidecar/);
  assert.equal(read(database, 'SELECT x FROM characters'), 100);
  assert.deepEqual(readdirSync(join(directory, 'backups')).sort(), [
    basename(path), basename(path) + '-wal',
  ]);
});

test('restore recreates a missing world, refuses orphaned files, and supports legacy worlds', async (t) => {
  const { directory, database, listener, world } = await fixture(t, { legacy: true });
  const path = await backupWorld(directory);
  world.close();
  await close(listener);
  rmSync(database);
  await assert.rejects(backupWorld(directory), /World database does not exist/);
  writeFileSync(database + '-wal', 'orphan');
  await assert.rejects(restoreWorld(directory, path), /sidecar/);
  assert.equal(readFileSync(database + '-wal', 'utf8'), 'orphan');
  assert.ok(!existsSync(database));
  rmSync(database + '-wal');

  writeFileSync(database + '.restore-lock', 'prior invocation');
  await assert.rejects(restoreWorld(directory, path), /Restore lock already exists/);
  assert.equal(readFileSync(database + '.restore-lock', 'utf8'), 'prior invocation');
  rmSync(database + '.restore-lock');
  assert.deepEqual(await restoreWorld(directory, path), { database, safetyBackup: null });
  assert.equal(read(database, 'SELECT balance FROM balances'), 44);
});

test('CLI rejects missing restore path and extra arguments before reading configuration', () => {
  for (const args of [['restore'], ['backup', 'one', 'two']]) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: tmpdir(), encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});
