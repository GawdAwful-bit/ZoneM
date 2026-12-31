import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadConfig, surfaceLevels } from './server.mjs';

const sidecars = ['-wal', '-shm', '-journal'];
const restoreLock = '.restore-lock';
const workerLock = '.zonem-host.lock';
const requiredWorkerSaves = new Set(['l01_escape', 'l02_garbage']);
const maxWorkerSaveBytes = 512 * 1024 * 1024;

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

async function reserveListener({ host, port }, operation = 'restoring') {
  const guard = createServer((socket) => socket.destroy());
  try {
    guard.listen({ host, port, exclusive: true });
    await once(guard, 'listening');
    return guard;
  } catch (error) {
    throw Error(`Cannot reserve ${host} port ${port} (${error.code ?? error.message}). Stop the dedicated server and free its configured port before ${operation}.`);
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

function checkedDirectory(path) {
  if (!entry(path)?.isDirectory()) throw Error(`Expected a real directory at ${path}`);
  return path;
}

function readManifest(path) {
  const info = entry(path);
  if (!info?.isFile() || info.size > 4096) throw Error(`Missing or invalid manifest: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw Error(`Invalid manifest: ${path}`, { cause: error });
  }
}

function validDigest(file) {
  return Number.isSafeInteger(file?.size) && file.size > 0 &&
    typeof file.sha256 === 'string' && file.sha256.length === 64 && /^[0-9a-f]+$/.test(file.sha256);
}

function validWorkerDigest(file) {
  return validDigest(file) && file.size <= maxWorkerSaveBytes;
}

async function digest(path) {
  if (!entry(path)?.isFile()) throw Error(`Expected a regular file at ${path}`);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha256: hash.digest('hex') };
}

async function copyChecked(source, target, expected) {
  const info = entry(source);
  if (!validDigest(expected) || !info?.isFile() || info.size !== expected.size)
    throw Error(`Missing file or invalid size in backup: ${source}`);
  copyFileSync(source, target, constants.COPYFILE_EXCL);
  const actual = await digest(target);
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256)
    throw Error(`Backup checksum mismatch: ${source}`);
}

function writeManifest(path, value) {
  writeFileSync(path, JSON.stringify(value) + '\n', { flag: 'wx', flush: true, mode: 0o600 });
}

function workerSaves(root) {
  return checkedDirectory(join(checkedDirectory(join(root, 'appdata')), 'zonem_saves'));
}

function workerSaveSource(root, level) {
  if (requiredWorkerSaves.has(level)) return workerSaves(root);
  const app = join(root, 'appdata');
  if (!entry(app)) return;
  checkedDirectory(app);
  const saves = join(app, 'zonem_saves');
  const manifest = join(saves, `zonem-${level}.json`);
  let hasSaveArtifacts = false;
  if (entry(saves)) {
    checkedDirectory(saves);
    if (entry(manifest)) return saves;
    hasSaveArtifacts = readdirSync(saves).some((file) => {
      const name = file.toLowerCase();
      return name.startsWith('.zonem-save-') || surfaceLevels.some((zone) =>
        name.startsWith(`zonem_${zone}_`) ||
        [`zonem-${zone}.json`, `zonem-${zone}.json.tmp`,
          `.zonem-${zone}-cleanup.json`, `.zonem-${zone}-cleanup.json.tmp`].includes(name));
    });
  }
  const mailboxes = join(app, 'zonem');
  const hasStarted = entry(mailboxes) && entry(join(checkedDirectory(mailboxes), 'worker-level.txt'));
  if (hasSaveArtifacts || hasStarted)
    throw Error(`Missing committed worker save manifest for ${level} with existing worker state: ${manifest}`);
}

async function copyWorkerSave(source, target, level, expectedManifest) {
  const name = `zonem-${level}.json`;
  const original = join(source, name);
  const copied = join(target, name);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  if (expectedManifest) await copyChecked(original, copied, expectedManifest);
  const saved = readManifest(expectedManifest ? copied : original);
  const stem = saved?.stem;
  const prefix = `zonem_${level}_`;
  if (
    saved?.version !== 1 || saved.level !== level || typeof stem !== 'string' ||
    !stem.startsWith(prefix) || stem.length !== prefix.length + 32 ||
    !/^[0-9a-f]+$/.test(stem.slice(prefix.length)) || !validWorkerDigest(saved) ||
    (saved.companion !== null && !validWorkerDigest(saved.companion))
  )
    throw Error(`Invalid committed worker save manifest for ${level}: ${join(source, name)}`);
  const companion = stem + '.scoc';
  if (saved.companion === null && entry(join(source, companion)))
    throw Error(`Unexpected script save beside the verified native save: ${join(source, companion)}`);
  await copyChecked(join(source, stem + '.scop'), join(target, stem + '.scop'), saved);
  if (saved.companion) await copyChecked(join(source, companion), join(target, companion), saved.companion);
  if (!expectedManifest)
    writeManifest(copied, {
      version: saved.version, level, stem, size: saved.size, sha256: saved.sha256,
      companion: saved.companion && { size: saved.companion.size, sha256: saved.companion.sha256 },
    });
  return expectedManifest ?? digest(copied);
}

function configuredWorkers(config) {
  return Object.entries({
    l01_escape: config.simulationGame,
    l02_garbage: config.garbageGame,
    l03_agroprom: config.agropromGame,
    k01_darkscape: config.darkscapeGame,
    ...config.additionalWorkers,
  }).filter(([, root]) => root);
}

function protectivePaths(directory, config) {
  return [...privateFiles(directory, config), config.database, ...configuredWorkers(config).map(([, root]) => root)];
}

async function createBundle(destination, protectedRoots, populate) {
  const output = canonical(resolve(destination));
  for (const root of protectedRoots.filter(Boolean)) {
    const suffix = relative(canonical(root), output);
    if (!suffix || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)))
      throw Error(`Choose a new folder outside the configured server files, worker installations and input bundle: ${output}`);
  }
  // Create the final directory exclusively. The top-level manifest marks it complete.
  mkdirSync(output, { mode: 0o700 });
  try {
    await populate(output);
    return output;
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

function bundledWorker(root, level) {
  return join(root, 'workers', level, 'appdata', 'zonem_saves');
}

export async function backupWorkerBundle(directory, destination) {
  if (!destination) throw Error('Specify the path to a new worker bundle folder.');
  const config = loadConfig(directory);
  const workers = configuredWorkers(config).map(([level, root]) => [level, canonical(root)]);
  if (!workers.length) throw Error('Configure a dedicated simulation worker before backing up worker saves.');
  if (workers.some(([,path],i)=>protectedPath(path,workers.filter((_,j)=>j!==i).map(([,dir])=>dir))))
    throw Error('Zones must use separate worker folders.');
  if (!statSync(config.database, { throwIfNoEntry: false })?.isFile())
    throw Error(`World database does not exist: ${config.database}`);
  const guard = await reserveListener(config, 'backing up worker saves');
  const locks = [];
  try {
    // Use the same exclusive lock as startWorker while reading each committed generation.
    for (const [, root] of workers) {
      checkedDirectory(root);
      if (!entry(join(root, '.zonem-host'))?.isFile()) throw Error(`Not a provisioned worker: ${root}`);
      const lock = join(root, workerLock);
      try {
        locks.push([lock, openSync(lock, 'wx', 0o600)]);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw Error(`Worker lock already exists: ${lock}. Stop the worker before backing up its save.`);
      }
    }
    const source = lockWorld(config.database);
    try {
      return await createBundle(destination, protectivePaths(directory, config), async (output) => {
        const snapshot = join(output, 'world.sqlite');
        await publishSnapshot(source, snapshot);
        const committed = {};
        const omittedWorkers = [];
        for (const [level, root] of workers) {
          const saves = workerSaveSource(root, level);
          if (saves) committed[level] = await copyWorkerSave(saves, bundledWorker(output, level), level);
          else omittedWorkers.push(level);
        }
        if (!Object.keys(committed).length) throw Error('No configured worker has a committed save.');
        writeManifest(join(output, 'bundle.json'), {
          version: 1, database: await digest(snapshot), workers: committed,
          ...(omittedWorkers.length && { omittedWorkers }),
        });
      });
    } finally {
      source.close();
    }
  } finally {
    try {
      const errors = [];
      for (const [lock, fd] of locks.reverse()) {
        try {
          closeSync(fd);
          rmSync(lock);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, 'Could not release all worker backup locks.');
    } finally {
      await new Promise((done) => guard.close(done));
    }
  }
}

export async function restoreWorkerBundle(directory, input, destination) {
  if (!input || !destination) throw Error('Specify a worker bundle and a new private destination folder.');
  const config = loadConfig(directory);
  const bundle = canonical(resolve(input));
  checkedDirectory(bundle);
  const manifest = readManifest(join(bundle, 'bundle.json'));
  const zones = Object.entries(manifest?.workers ?? {});
  const omitted = manifest?.omittedWorkers;
  if (manifest?.version !== 1 || !validDigest(manifest.database) || !zones.length ||
    zones.some(([level, expected]) => !surfaceLevels.includes(level) || !validDigest(expected)) ||
    (omitted !== undefined && (!Array.isArray(omitted) || !omitted.length || new Set(omitted).size !== omitted.length ||
      omitted.some((level) => !surfaceLevels.includes(level) || requiredWorkerSaves.has(level) ||
        Object.hasOwn(manifest.workers, level)))))
    throw Error(`Invalid worker bundle manifest: ${join(bundle, 'bundle.json')}`);
  const snapshot = join(bundle, 'world.sqlite');
  requireStandalone(snapshot);
  const sourceWorkers = checkedDirectory(join(bundle, 'workers'));
  if (omitted?.some((level) => entry(join(sourceWorkers, level))))
    throw Error('The worker bundle contains files for a map marked as omitted.');
  const guard = await reserveListener(config, 'restoring worker saves');
  try {
    return await createBundle(destination, [...protectivePaths(directory, config), bundle], async (output) => {
      const database = join(output, 'world.sqlite');
      await copyChecked(snapshot, database, manifest.database);
      const restored = openDatabase(database);
      try {
        validateWorld(restored);
      } finally {
        restored.close();
      }
      requireStandalone(database);
      for (const [level, expected] of zones) {
        const source = workerSaves(checkedDirectory(join(sourceWorkers, level)));
        await copyWorkerSave(source, bundledWorker(output, level), level, expected);
      }
      writeManifest(join(output, 'bundle.json'), {
        version: 1, database: manifest.database, workers: manifest.workers, ...(omitted && { omittedWorkers: omitted }),
      });
    });
  } finally {
    await new Promise((done) => guard.close(done));
  }
}

function reportOmittedWorkers(output) {
  const { omittedWorkers } = readManifest(join(output, 'bundle.json'));
  if (omittedWorkers?.length) console.log(`No committed save for unused maps: ${omittedWorkers.join(', ')}`);
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [command, path, ...extra] = process.argv.slice(2);
  try {
    const directory = dirname(script);
    if (path === '--with-worker-saves' && command === 'backup' && extra.length === 1) {
      const output = await backupWorkerBundle(directory, extra[0]);
      console.log(`World and worker saves backed up to ${output}`);
      reportOmittedWorkers(output);
    } else if (path === '--with-worker-saves' && command === 'restore' && extra.length === 2) {
      const output = await restoreWorkerBundle(directory, ...extra);
      console.log(`World and worker saves restored to ${output}`);
      reportOmittedWorkers(output);
    } else if (path === '--with-worker-saves' || extra.length ||
      !['backup', 'restore'].includes(command) || (command === 'restore' && !path)) {
      throw Error([
        'Usage: backup.mjs backup [snapshot-path] | backup.mjs restore <snapshot-path>',
        '       backup.mjs backup --with-worker-saves <new-bundle-folder>',
        '       backup.mjs restore --with-worker-saves <bundle-folder> <new-private-folder>',
      ].join('\n'));
    } else if (command === 'backup') {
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
