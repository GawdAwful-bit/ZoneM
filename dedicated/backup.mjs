import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './server.mjs';

const sidecars = ['-wal', '-shm', '-journal'];
const restoreLock = '.restore-lock';

function entry(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function canonical(path) {
  if (entry(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(canonical(parent), basename(path));
}

function protectedPath(path, paths) {
  const key = (value) => {
    const fullPath = canonical(value);
    return process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
  };
  return paths.filter(Boolean).some((other) => key(path) === key(other));
}

function privateFiles(directory, config) {
  return [
    resolve(directory, 'server.cfg'),
    config.accounts,
    config.tlsCert,
    config.tlsKey,
    config.passwordFile,
    config.bannedFile,
    config.log,
    config.directory,
  ];
}

function snapshotPath(directory, kind) {
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  return resolve(directory, 'backups', `world-${kind}-${time}-${randomUUID()}.sqlite`);
}

function validateWorld(db) {
  const tables = new Set(
    db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all()
      .map(({ name }) => name),
  );
  const columns = (table) =>
    db.prepare("SELECT name, type, pk FROM pragma_table_info(?, 'main')").all(table);
  const signature = (table) =>
    columns(table).map(({ name, type, pk }) => `${name}:${type.toUpperCase()}:${pk}`).join(',');
  const current = tables.has('characters') && tables.has('world_meta');
  const legacy = !tables.has('characters') && !tables.has('world_meta') && tables.has('balances') &&
    signature('balances') === 'player_id:TEXT:1,balance:INTEGER:0';
  if (
    !tables.has('receipts') ||
    signature('receipts') !== 'player:TEXT:1,request:TEXT:2,payload:TEXT:0,result:TEXT:0' ||
    (!current && !legacy)
  )
    throw Error('This database does not have a recognized ZoneM world schema.');
  if (current) {
    const characters = new Set(columns('characters').map(({ name }) => name));
    if (
      ['player', 'character_id', 'level', 'x', 'y', 'z', 'yaw', 'updated'].some((name) => !characters.has(name)) ||
      signature('world_meta') !== 'key:TEXT:1,value:TEXT:0'
    )
      throw Error('This database does not have a recognized ZoneM world schema.');
    const meta = db.prepare("SELECT key, value FROM main.world_meta WHERE key IN ('world_id', 'schema')").all();
    const metadata = new Map(meta.map(({ key, value }) => [key, value]));
    if (metadata.get('schema') !== '1' || !/^[a-f0-9]{32}$/.test(metadata.get('world_id')))
      throw Error('This database does not have recognized ZoneM world metadata.');
  }
  const integrity = db.prepare('PRAGMA main.integrity_check(1)').get();
  if (integrity?.integrity_check !== 'ok') throw Error('The ZoneM database failed SQLite integrity checking.');
}

function openDatabase(path, readOnly = true) {
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function requireStandalone(path) {
  if (sidecars.some((suffix) => entry(path + suffix)))
    throw Error(`SQLite sidecar files are present for ${path}. Use a standalone ZoneM snapshot.`);
}

async function publishSnapshot(source, destination) {
  if (entry(destination)) throw Error(`Destination already exists: ${destination}`);
  requireStandalone(destination);
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.zonem-backup-'));
  const temporary = join(staging, 'snapshot.sqlite');
  try {
    closeSync(openSync(temporary, 'wx', 0o600));
    await backup(source, temporary);
    const check = openDatabase(temporary, false);
    try {
      const { journal_mode: mode } = check.prepare('PRAGMA journal_mode = DELETE').get();
      if (mode !== 'delete') throw Error('Could not create a standalone SQLite snapshot.');
      validateWorld(check);
    } finally {
      check.close();
    }
    requireStandalone(temporary);
    requireStandalone(destination);
    // Publish a complete file atomically, failing if another process created the destination.
    linkSync(temporary, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function backupWorld(directory, output) {
  const config = loadConfig(directory);
  const destination = output ? resolve(output) : snapshotPath(directory, 'backup');
  if (protectedPath(destination, [
    ...privateFiles(directory, config), config.database,
    ...sidecars.map((suffix) => config.database + suffix), config.database + restoreLock,
  ]))
    throw Error('Choose a snapshot path separate from the configured server files.');
  if (!statSync(config.database, { throwIfNoEntry: false })?.isFile())
    throw Error(`World database does not exist: ${config.database}`);
  const source = openDatabase(config.database);
  try {
    await publishSnapshot(source, destination);
    return destination;
  } finally {
    source.close();
  }
}

async function reserveListener({ host, port }) {
  const guard = createServer((socket) => socket.destroy());
  try {
    guard.listen({ host, port, exclusive: true });
    await once(guard, 'listening');
    return guard;
  } catch (error) {
    throw Error(`Cannot reserve ${host} port ${port} (${error.code ?? error.message}). Stop the dedicated server and free its configured port before restoring.`);
  }
}

function lockWorld(path) {
  const db = openDatabase(path, false);
  try {
    // In exclusive locking mode SQLite retains its lock after the empty transaction.
    db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; ROLLBACK;');
    return db;
  } catch (error) {
    db.close();
    throw Error(`Cannot lock the current database. Close the server and other SQLite tools before restoring. ${error.message}`);
  }
}

export async function restoreWorld(directory, input) {
  if (!input) throw Error('Specify the path to a ZoneM snapshot.');
  const config = loadConfig(directory);
  const database = canonical(config.database);
  const inputPath = resolve(input);
  if (protectedPath(database, privateFiles(directory, config)))
    throw Error('The configured database overlaps another server file.');
  if (!statSync(inputPath, { throwIfNoEntry: false })?.isFile())
    throw Error(`Snapshot does not exist: ${inputPath}`);
  if (protectedPath(inputPath, [
    database, ...sidecars.map((suffix) => database + suffix), database + restoreLock,
    ...privateFiles(directory, config),
  ]))
    throw Error('Choose a snapshot separate from the configured server files.');
  const sourcePath = canonical(inputPath);
  requireStandalone(sourcePath);
  const source = openDatabase(sourcePath);
  try {
    // Pin the exact version we validate for the entire copy.
    source.exec('BEGIN');
    validateWorld(source);
    const guard = await reserveListener(config);
    try {
      mkdirSync(dirname(database), { recursive: true });
      const lock = database + restoreLock;
      let lockFile;
      try {
        lockFile = openSync(lock, 'wx', 0o600);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw Error(`Restore lock already exists: ${lock}`);
      }
      try {
        const current = entry(database);
        if (!current) {
          // Refuse orphaned SQLite sidecars before creating a replacement.
          await publishSnapshot(source, database);
          return { database, safetyBackup: null };
        }
        if (!current.isFile() || current.nlink !== 1 || entry(config.database)?.isSymbolicLink())
          throw Error('Restore requires the configured world database to be a regular file without aliases.');

        const safetyBackup = snapshotPath(directory, 'before-restore');
        const previous = lockWorld(database);
        try {
          await publishSnapshot(previous, safetyBackup);
        } finally {
          previous.close();
        }

        try {
          // SQLite replaces the contents in a transaction and handles the target's journal.
          await backup(source, database);
        } catch (error) {
          throw Error(`Could not restore the database. Safety snapshot: ${safetyBackup}. ${error.message}`);
        }
        return { database, safetyBackup };
      } finally {
        closeSync(lockFile);
        rmSync(lock);
      }
    } finally {
      await new Promise((done) => guard.close(done));
    }
  } finally {
    source.close();
  }
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [command, path, ...extra] = process.argv.slice(2);
  try {
    const directory = dirname(script);
    if (extra.length || !['backup', 'restore'].includes(command) || (command === 'restore' && !path))
      throw Error('Usage: backup.mjs backup [snapshot-path] | backup.mjs restore <snapshot-path>');
    if (command === 'backup') {
      console.log(`Snapshot saved to ${await backupWorld(directory, path)}`);
    } else {
      const { database, safetyBackup } = await restoreWorld(directory, path);
      if (safetyBackup) console.log(`Previous world saved to ${safetyBackup}`);
      console.log(`World restored to ${database}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
