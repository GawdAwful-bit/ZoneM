import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupWorld, restoreWorld } from '../dedicated/backup.mjs';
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

test('recover committed ownership after a crash and restore both populated snapshots', async (t) => {
  const { directory, database, listener, world: legacy } = await fixture(t, { legacy: true });
  legacy.close();
  const store = openStore(database, [], true);
  const { world } = store;
  const players = new Map(['alpha', 'bravo'].map((id, slot) => [
    id, { characterId: world.character(id).id, pose: { ...cordonSpawn(slot), id } },
  ]));
  const alpha = players.get('alpha').pose;
  let snapshot;
  try {
    world.checkpoint(players.values());
    assert.equal(world.interact(alpha, { action: 'take', revision: 1 }, players), 'TAKEN');
    snapshot = await backupWorld(directory);
    assert.equal(world.interact(alpha, { action: 'give', target: 'bravo', revision: 2 }, players), 'GIVEN');
  } finally {
    store.close();
  }

  // Terminate a separate writer with a committed pose and an unfinished transaction.
  const crash = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL; UPDATE characters SET x=x+1 WHERE player='alpha';");
    db.exec("BEGIN IMMEDIATE; DELETE FROM characters; DELETE FROM world_items;");
    process.exit(23);
  `, database], { encoding: 'utf8', timeout: 10000 });
  assert.equal(crash.status, 23, crash.stderr);
  assert.ok(existsSync(database + '-wal'));

  function verify(owner, revision, offset) {
    assert.equal(read(database, 'SELECT count(*) FROM characters'), 2);
    assert.equal(read(database, 'SELECT count(*) FROM world_items'), 1);
    assert.equal(read(database, 'SELECT balance FROM balances'), 44);
    const recovered = openStore(database, [], true);
    try {
      assert.equal(recovered.world.worldId, world.worldId);
      assert.equal(recovered.world.supply().owner, owner);
      assert.equal(recovered.world.supply().revision, revision);
      for (const [id, player] of players) {
        const { id: playerId, ...spawn } = player.pose;
        if (playerId === 'alpha') spawn.x += offset;
        assert.deepEqual(recovered.world.character(id), { id: player.characterId, spawn });
      }
    } finally {
      recovered.close();
    }
  }
  verify('bravo', 3, 1);
  await close(listener);
  const { safetyBackup } = await restoreWorld(directory, snapshot);
  verify('alpha', 2, 0);
  await restoreWorld(directory, safetyBackup);
  verify('bravo', 3, 1);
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
