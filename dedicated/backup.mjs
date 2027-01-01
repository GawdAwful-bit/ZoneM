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
const receiptPaths = (world) => [world, `${world}.native-receipts.sqlite`, `${world}.native-receipt-boots.sqlite`];
const receiptProof = { 'worker-level.txt': 65, 'worker-epoch.txt': 30, 'quit.txt': 96, 'worker-saved.txt': 96 };
const receiptCommand = { 'commands.txt': 256, 'results.txt': 16384 };
const receiptSnapshotMarker = 'managed_receipt_backup';

function hasReceiptState(world) {
  return receiptPaths(world).slice(1).some((path) => ['', ...sidecars].some((suffix) => entry(path + suffix)));
}

function requireOrdinaryBackup(config, input) {
  if (config.nativeLootReceipts || hasReceiptState(config.database) || (input && hasReceiptState(input)))
    throw Error('Managed receipt state requires --with-managed-receipts.');
}

function managedSnapshot(db) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='world_meta'").get() &&
    db.prepare('SELECT 1 FROM world_meta WHERE key=?').get(receiptSnapshotMarker);
}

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

async function publishSnapshot(source, destination, validate = validateWorld) {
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
      validate(check);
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
  requireOrdinaryBackup(config);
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
    if (managedSnapshot(source)) throw Error('Managed receipt state requires --with-managed-receipts.');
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
  requireOrdinaryBackup(config, inputPath);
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
    if (managedSnapshot(source)) throw Error('Managed receipt state requires --with-managed-receipts.');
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
          if (managedSnapshot(previous)) throw Error('Managed receipt state requires --with-managed-receipts.');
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

function readManifest(path, limit = 4096) {
  const info = entry(path);
  if (!info?.isFile() || info.size > limit) throw Error(`Missing or invalid manifest: ${path}`);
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
  requireOrdinaryBackup(config);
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
      if (managedSnapshot(source)) throw Error('Managed receipt state requires --with-managed-receipts.');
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
  requireOrdinaryBackup(config, join(resolve(input), 'world.sqlite'));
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
        if (managedSnapshot(restored)) throw Error('Managed receipt state requires --with-managed-receipts.');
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

const validSquadWorld = (value) => typeof value === 'string' && value.length === 32 && !/[^0-9a-f]/.test(value);
const validSquadDirectory = (value) => typeof value === 'string' && value.length <= 96 &&
  /^(?:0|-?[1-9][0-9]*):-?[1-9][0-9]*:[1-9][0-9]*$/.test(value) && !/[\r\n]/.test(value);
const squadCheckpointTables = ['squad_world_checkpoint_targets', 'squad_world_checkpoint_moves', 'squad_world_checkpoint_squads'];
const validSquadHash = (value) => typeof value === 'string' && value.length === 64 && !/[^0-9a-f]/.test(value);
const validSquadEpoch = (value) => typeof value === 'string' && value.length === 29 && !/[^0-9]/.test(value);
const validSquadGeneration = (level, stem, native, marshal) => typeof stem === 'string' &&
  stem.startsWith(`zonem_${level}_`) && validSquadWorld(stem.slice(`zonem_${level}_`.length)) &&
  validSquadHash(native) && validSquadHash(marshal) && native !== marshal;

// Match the squad authority's directory identity exactly. A pathname alone
// cannot prove that the current worker owns the checkpoint's stable world.
function squadDirectory(root) {
  const stat = lstatSync(root, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n || stat.birthtimeNs <= 0n)
    throw Error('Squad receipt backup requires a stable local worker directory.');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function managedSquadHistory(world, identities, schema) {
  const retired = new Map(), incoming = new Map(), adoptions = new Map(), retiredEpochs = new Set();
  function record(source, destination) {
    const from = identities.get(source), to = identities.get(destination);
    if (!from || !to || from.level === to.level || retired.has(source) || incoming.has(destination))
      throw Error('Ambiguous managed squad checkpoint history.');
    retired.set(source, destination);
    incoming.set(destination, source);
    return { from, to };
  }
  const legacy = schema.get('squad_checkpoint_moves');
  if (legacy) {
    if (legacy.type !== 'table') throw Error('Unrecognized managed squad checkpoint schema.');
    for (const { source_world, destination_world } of world.prepare('SELECT source_world, destination_world FROM squad_checkpoint_moves').iterate())
      record(source_world, destination_world);
  }

  const blocked = schema.get('squad_world_checkpoint_blocked');
  if (blocked || squadCheckpointTables.some(name => schema.get(name))) {
    if (blocked?.type !== 'view' || !squadCheckpointTables.every(name => schema.get(name)?.type === 'table'))
      throw Error('Unrecognized managed squad checkpoint schema.');
    const targets = new Map(world.prepare('SELECT * FROM squad_world_checkpoint_targets').all().map(row => [row.world, row]));
    const moves = new Map();
    for (const row of world.prepare('SELECT * FROM squad_world_checkpoint_moves').iterate()) {
      const { source_world, destination_world, source_epoch, destination_epoch, source_stem, source_native, source_marshal,
        destination_stem, destination_native, destination_marshal, first_seq, last_seq } = row;
      const { from, to } = record(source_world, destination_world);
      const target = targets.get(destination_world);
      if (target?.source_world !== source_world || target.stem !== source_stem || target.native !== source_native ||
          target.marshal !== source_marshal || !validSquadGeneration(from.level, source_stem, source_native, source_marshal) ||
          !validSquadGeneration(to.level, destination_stem, destination_native, destination_marshal) || source_native === destination_native ||
          !validSquadEpoch(source_epoch) || !validSquadEpoch(destination_epoch) || source_epoch === destination_epoch ||
          !Number.isSafeInteger(first_seq) || first_seq < 1 || !Number.isSafeInteger(last_seq) || last_seq <= first_seq)
        throw Error('Ambiguous managed squad checkpoint history.');
      targets.delete(destination_world);
      moves.set(source_world, 0);
      retiredEpochs.add(source_epoch);
      adoptions.set(destination_world, { epoch: destination_epoch, stem: destination_stem, native: destination_native, marshal: destination_marshal });
    }
    if (targets.size) throw Error('Managed squad checkpoint reservation is still in flight.');
    const recorded = world.prepare(`SELECT s.source_world,s.revision,s.roster,s.dead,s.evidence,s.squad_id,
      a.revision AS current_revision,a.roster AS current_roster,a.owner_world AS current_owner
      FROM squad_world_checkpoint_squads s LEFT JOIN squad_authority a ON a.id=s.squad_id`);
    const deaths = world.prepare('SELECT member_id FROM squad_deaths WHERE squad_id=?');
    for (const row of recorded.iterate()) {
      const count = moves.get(row.source_world);
      const dead = JSON.parse(row.dead);
      const current = new Set(deaths.all(row.squad_id).map(({ member_id }) => member_id));
      if (count === undefined || !Number.isSafeInteger(row.revision) || row.revision < 2 ||
          !Number.isSafeInteger(row.current_revision) || row.revision > row.current_revision || row.roster !== row.current_roster ||
          !validSquadHash(row.evidence) || !Array.isArray(dead) || new Set(dead).size !== dead.length ||
          dead.some(member => !current.has(member)) || (row.revision === row.current_revision &&
            (row.current_owner !== retired.get(row.source_world) || dead.length !== current.size)))
        throw Error('Ambiguous managed squad checkpoint cohort.');
      moves.set(row.source_world, count + 1);
    }
    if ([...moves.values()].some(count => count < 2)) throw Error('Incomplete managed squad checkpoint cohort.');
    const fenced = world.prepare('SELECT world FROM squad_world_checkpoint_blocked').all();
    if (fenced.length !== moves.size || new Set(fenced.map(row => row.world)).size !== moves.size ||
        fenced.some(row => !moves.has(row.world))) throw Error('Managed squad checkpoint fences do not match the adoption history.');
  }

  // A worker can be adopted and later retired, but the chain must end at a
  // current identity. Traversing from roots also detects disconnected cycles.
  let visited = 0;
  for (const source of retired.keys()) {
    if (incoming.has(source)) continue;
    for (let node = source; retired.has(node); node = retired.get(node)) visited++;
  }
  if (visited !== retired.size) throw Error('Cyclic managed squad checkpoint history.');
  return { retired, retiredEpochs, adoptions };
}

function managedSquads(world, workers, tracking) {
  const required = ['squad_workers', 'squad_authority', 'squad_authority_members', 'squad_deaths'];
  const schema = world.prepare('SELECT type FROM sqlite_schema WHERE name=?');
  const hasTable = name => schema.get(name)?.type === 'table';
  if (!tracking) {
    if ([...required, 'squad_checkpoint_moves', ...squadCheckpointTables]
      .some((name) => hasTable(name) && world.prepare(`SELECT 1 FROM ${name} LIMIT 1`).get()))
      throw Error('Managed squad identity state requires a squad-tracked receipt bundle.');
    return;
  }
  if (!required.every(hasTable) ||
      world.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='squad_workers'").get())
    throw Error('Unrecognized managed squad identity schema.');
  const bindings = new Map();
  const identities = new Map(), directories = new Set();
  for (const { directory, level, world: identity } of world.prepare('SELECT directory, level, world FROM squad_workers').all()) {
    if (!surfaceLevels.includes(level) || !validSquadDirectory(directory) ||
        !validSquadWorld(identity) || identities.has(identity) || directories.has(directory))
      throw Error('Divergent or extra managed squad worker binding.');
    identities.set(identity, { directory, level });
    directories.add(directory);
  }
  const { retired, adoptions, retiredEpochs } = managedSquadHistory(world, identities, schema);
  for (const [identity, { directory, level }] of identities) {
    if (retired.has(identity)) continue;
    if (!workers.has(level) || bindings.has(level)) throw Error('Divergent or extra managed squad worker binding.');
    bindings.set(level, { directory, world: identity });
  }
  if (bindings.size !== workers.size || [...workers.values()].some(worker => retiredEpochs.has(worker.epoch)))
    throw Error('Missing managed squad binding for a sealed worker or a retired epoch is still sealed.');
  if (world.prepare(`SELECT 1 FROM squad_authority WHERE lease IS NOT NULL OR destination_level IS NOT NULL
      OR destination_world IS NOT NULL OR checkpoint IS NOT NULL LIMIT 1`).get())
    throw Error('Managed squad transfer lease is still in flight.');
  for (const { owner_level, owner_world } of world.prepare('SELECT owner_level, owner_world FROM squad_authority').iterate())
    if (bindings.get(owner_level)?.world !== owner_world) throw Error('Managed squad owner is outside the sealed worker bindings.');
  const retiredDirectories = new Set([...retired.keys()].map(identity => identities.get(identity).directory));
  return { bindings, retiredDirectories, adoptions };
}

function managedData([world, journal, boots], { squadTracking = false } = {}) {
  validateWorld(world);
  for (const db of [journal, boots])
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok')
      throw Error('Managed receipt database failed SQLite integrity checking.');
  const schema = (db) => db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*' ORDER BY name")
    .all().map(({ name }) => name).join(',');
  if (schema(journal) !== 'receipt_intents,receipt_journal,receipt_worker_cursors,receipt_worker_rejections' ||
      schema(boots) !== 'receipt_boot_world,receipt_worker_boots') throw Error('Unrecognized managed receipt database schema.');
  const worldId = world.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value;
  if (!/^[a-f0-9]{32}$/.test(worldId) ||
      !journal.prepare('SELECT 1 FROM receipt_journal WHERE slot=1 AND world_id=? AND version IN (1,2)').get(worldId) ||
      !boots.prepare('SELECT 1 FROM receipt_boot_world WHERE slot=1 AND world_id=?').get(worldId))
    throw Error('Managed receipt databases belong to different worlds.');
  if (journal.prepare(`SELECT 1 FROM receipt_journal WHERE slot=1 AND version=1
      AND EXISTS(SELECT 1 FROM receipt_intents WHERE confirmed=1)`).get())
    throw Error('Legacy native receipt confirmations require reconciliation before backup.');
  const workers = new Map();
  for (const row of boots.prepare('SELECT level, root, epoch, shutdown_hash FROM receipt_worker_boots').all()) {
    if (!surfaceLevels.includes(row.level) || typeof row.root !== 'string' || !isAbsolute(row.root) ||
        !/^[0-9]{29}$/.test(row.epoch) || !/^[a-f0-9]{64}$/.test(row.shutdown_hash))
      throw Error('Managed receipt backup requires sealed worker shutdowns.');
    workers.set(row.level, row);
  }
  if (!workers.has('l01_escape')) throw Error('Managed receipt backup requires a sealed Cordon worker.');
  const character = world.prepare('SELECT 1 FROM characters WHERE character_id=?');
  const credit = world.prepare('SELECT character_id,section,count,condition,ammo FROM loot_receipts WHERE id=?');
  const cursor = journal.prepare('SELECT last_seq FROM receipt_worker_cursors WHERE level=? AND epoch=?');
  const intents = new Map();
  for (const row of journal.prepare('SELECT * FROM receipt_intents ORDER BY ordinal').all()) {
    const grant = JSON.parse(row.grant);
    const result = credit.get(row.id);
    if (workers.get(row.level)?.epoch !== row.epoch || !character.get(row.character_id) ||
        !Number.isSafeInteger(row.command_seq) || row.command_seq < 1 || !(cursor.get(row.level, row.epoch)?.last_seq >= row.command_seq) ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.id) ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(row.target) || row.target === '-' ||
        !/^[A-Za-z0-9_-]{1,96}$/.test(row.token) || row.token === '-' ||
        ![0, 1].includes(row.confirmed) || grant?.id !== row.id || !/^[A-Za-z0-9_.-]{1,96}$/.test(grant.section) || grant.section === '-' ||
        !Number.isInteger(grant.count) || grant.count < 1 || grant.count > 16 ||
        !Number.isFinite(grant.condition) || grant.condition < 0 || grant.condition > 1 ||
        !Number.isInteger(grant.ammo) || grant.ammo < 0 || grant.ammo > 100 ||
        (result && (!row.confirmed || result.character_id !== row.character_id || !sameItem(result, grant))))
      throw Error('Managed receipt journal is inconsistent with the sealed world.');
    if (!row.confirmed) {
      if (intents.has(row.level)) throw Error('Multiple unresolved receipts for a sealed worker.');
      intents.set(row.level, { ...row, grant });
    }
  }
  return { worldId, workers, intents, squads: managedSquads(world, workers, squadTracking) };
}

const sameItem = (first, second) => first && ['section', 'count', 'condition', 'ammo'].every((key) => first[key] === second[key]);

function readManagedFile(path, max) {
  const info = entry(path);
  if (!info?.isFile() || info.nlink !== 1 || info.size > max)
    throw Error(`Missing or invalid managed receipt evidence: ${path}`);
  const contents = readFileSync(path);
  if (contents.length !== info.size) throw Error('Managed receipt evidence changed while reading.');
  return contents;
}

async function receiptWorkerFiles(source, target, worker, intent, { squad, adoption, expected } = {}) {
  const { level, epoch, shutdown_hash } = worker;
  const sourceSaves = workerSaves(source);
  const sourceIo = checkedDirectory(join(source, 'appdata', 'zonem'));
  const targetSaves = bundledWorker(target, level);
  const targetIo = join(target, 'workers', level, 'appdata', 'zonem');
  const name = `zonem-${level}.json`;
  readManagedFile(join(sourceSaves, name), 4096);
  const manifest = await digest(join(sourceSaves, name));
  if (manifest.sha256 !== shutdown_hash || (expected &&
      (manifest.size !== expected.manifest.size || manifest.sha256 !== expected.manifest.sha256)))
    throw Error(`Managed receipt worker ${level} does not match its shutdown seal.`);
  await copyWorkerSave(sourceSaves, targetSaves, level, manifest);
  const saved = readManifest(join(targetSaves, name));
  if (!saved.companion) throw Error(`Managed receipt worker ${level} requires its Marshal save.`);
  if (adoption?.epoch === epoch && (saved.stem !== adoption.stem || saved.sha256 !== adoption.native ||
      saved.companion.sha256 !== adoption.marshal)) throw Error(`Managed worker ${level} does not match the adopted checkpoint.`);
  if (saved.previous !== undefined) {
    const previous = saved.previous;
    if (previous?.version !== 1 || previous.level !== level || previous.stem === saved.stem ||
        typeof previous.stem !== 'string' || previous.stem.length !== `zonem_${level}_`.length + 32 ||
        !new RegExp(`^zonem_${level}_[a-f0-9]{32}$`).test(previous.stem) || !validWorkerDigest(previous) ||
        (previous.companion !== null && !validWorkerDigest(previous.companion)))
      throw Error('Invalid previous sealed worker save.');
    await copyChecked(join(sourceSaves, previous.stem + '.scop'), join(targetSaves, previous.stem + '.scop'), previous);
    if (previous.companion)
      await copyChecked(join(sourceSaves, previous.stem + '.scoc'), join(targetSaves, previous.stem + '.scoc'), previous.companion);
  }
  mkdirSync(targetIo, { recursive: true, mode: 0o700 });
  const proof = {};
  const evidence = {};
  if (!squad && entry(join(sourceIo, 'squad-epoch.txt')))
    throw Error(`Managed worker ${level} has squad tracking evidence without a sealed squad binding.`);
  const wanted = { ...receiptProof, ...(squad && { 'squad-epoch.txt': 30 }), ...(intent && receiptCommand) };
  if (expected && (Object.keys(expected.proof).length !== Object.keys(wanted).length ||
      Object.keys(wanted).some((file) => !validDigest(expected.proof[file]))))
    throw Error('Invalid managed receipt proof manifest.');
  for (const [file, limit] of Object.entries(wanted)) {
    const data = readManagedFile(join(sourceIo, file), limit);
    proof[file] = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    if (expected && (proof[file].size !== expected.proof[file].size || proof[file].sha256 !== expected.proof[file].sha256))
      throw Error(`Managed receipt proof checksum mismatch: ${file}`);
    writeFileSync(join(targetIo, file), data, { flag: 'wx', mode: 0o600, flush: true });
    evidence[file] = data.toString('utf8');
  }
  if (evidence['worker-level.txt'] !== `${level}\n` || evidence['worker-epoch.txt'] !== `${epoch}\n` ||
      evidence['quit.txt'] !== `save ${saved.stem}\n` || evidence['worker-saved.txt'] !== `${saved.stem} marshal\n`)
    throw Error(`Managed receipt worker ${level} has invalid shutdown proof.`);
  if (squad && evidence['squad-epoch.txt'] !== `${epoch}\n`)
    throw Error(`Managed squad tracking epoch does not match the sealed ${level} worker.`);
  if (intent) {
    const { parseWorkerResult } = await import('../src/corpses.mjs');
    const bound = `${intent.command_seq} claim ${intent.target} ${intent.token} receipt-v1 ${epoch}\n`;
    const command = evidence['commands.txt'];
    const reply = parseWorkerResult('claim', evidence['results.txt']);
    const matches = reply?.seq === intent.command_seq && command === bound &&
      reply.epoch === epoch && reply.target === intent.target && reply.token === intent.token;
    if (!matches || !(reply.kind === 'rejected' || (reply.kind === 'item' && sameItem(reply.item, intent.grant))))
      throw Error(`Managed receipt worker ${level} has no definitive retained claim reply.`);
  }
  return { manifest, proof };
}

export async function backupManagedReceiptBundle(directory, destination) {
  const config = loadConfig(directory);
  if (!config.nativeLootReceipts || !destination) throw Error('Configure nativeLootReceipts and specify a new bundle folder.');
  const roots = new Map(configuredWorkers(config).map(([level, root]) => [level, canonical(root)]));
  const paths = [...roots.values()];
  if (paths.some((root, index) => paths.some((other, otherIndex) => {
    if (index === otherIndex) return false;
    const suffix = relative(root, other);
    return !suffix || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep));
  }))) throw Error('Managed workers must use separate, non-nested directories.');
  const locks = [], databases = [];
  const sources = receiptPaths(config.database);
  try {
    for (const root of roots.values()) {
      checkedDirectory(root);
      if (!entry(join(root, '.zonem-host'))?.isFile()) throw Error('Expected a provisioned managed worker.');
      const lock = join(root, workerLock);
      try { locks.push([lock, openSync(lock, 'wx', 0o600)]); }
      catch (error) {
        if (error.code === 'EEXIST') throw Error('Managed worker is locked. Stop the server and every worker before backing up.');
        throw error;
      }
    }
    for (const path of sources) {
      const file = entry(path);
      if (!file?.isFile() || file.nlink !== 1) throw Error('Managed receipt backup requires three regular SQLite files.');
      databases.push(lockWorld(path));
    }
    const managed = managedData(databases, config);
    if ([...managed.workers].some(([level, worker]) => roots.get(level) !== worker.root))
      throw Error('Configured managed workers do not match the sealed directory identities.');
    if (managed.squads) {
      for (const [level, root] of roots) {
        const directory = squadDirectory(root);
        const binding = managed.squads.bindings.get(level);
        if (managed.squads.retiredDirectories.has(directory)) throw Error('Configured worker is a retired managed squad identity.');
        if (binding && directory !== binding.directory)
          throw Error('Managed squad binding does not match the sealed worker directory identity.');
      }
    }
    const unusedWorkers = [...roots.keys()].filter((level) => !managed.workers.has(level));
    if (unusedWorkers.some((level) => entry(join(roots.get(level), 'appdata'))))
      throw Error('Unsealed managed worker contains appdata.');
    return await createBundle(destination, [...protectivePaths(directory, config), ...sources], async (output) => {
      const files = receiptPaths(join(output, 'world.sqlite'));
      const sqlite = [];
      for (const [index, file] of files.entries()) {
        await publishSnapshot(databases[index], file, index === 0 ? (snapshot) => {
          validateWorld(snapshot);
          snapshot.prepare('INSERT OR IGNORE INTO world_meta VALUES (?, ?)').run(receiptSnapshotMarker, '1');
        } : () => {});
        sqlite.push(await digest(file));
      }
      const workers = {};
      for (const [level, worker] of managed.workers) {
        const squad = managed.squads?.bindings.get(level);
        workers[level] = await receiptWorkerFiles(roots.get(level), output, worker, managed.intents.get(level),
          { squad, adoption: managed.squads?.adoptions.get(squad?.world) });
      }
      writeManifest(join(output, 'bundle.json'), { version: 2, kind: 'managed-receipts', worldId: managed.worldId,
        sqlite, workers, unusedWorkers, ...(managed.squads && { squadWorkers: Object.fromEntries(managed.squads.bindings) }) });
    });
  } finally {
    const errors = [];
    for (const db of databases.reverse()) { try { db.close(); } catch (error) { errors.push(error); } }
    for (const [lock, fd] of locks.reverse()) {
      try { closeSync(fd); rmSync(lock); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Could not release managed receipt backup locks.');
  }
}

export async function restoreManagedReceiptBundle(directory, input, destination, sourceGame) {
  if (!input || !destination || !sourceGame) throw Error('Specify a managed receipt bundle, a new destination, and a closed source Game.');
  const config = loadConfig(directory);
  const bundle = checkedDirectory(canonical(resolve(input)));
  const game = checkedDirectory(canonical(resolve(sourceGame)));
  if (entry(join(game, workerLock))) throw Error('Use a closed source Game for managed receipt restore.');
  const manifest = readManifest(join(bundle, 'bundle.json'), 65536);
  const levels = Object.keys(manifest?.workers ?? {});
  const unused = manifest?.unusedWorkers;
  const squads = manifest?.squadWorkers;
  if (manifest?.version !== 2 || manifest.kind !== 'managed-receipts' || !/^[a-f0-9]{32}$/.test(manifest.worldId) ||
      !Array.isArray(manifest.sqlite) || manifest.sqlite.length !== 3 || !manifest.sqlite.every(validDigest) ||
      !levels.includes('l01_escape') || !Array.isArray(unused) ||
      new Set([...levels, ...unused]).size !== levels.length + unused.length ||
      [...levels, ...unused].some((level) => !surfaceLevels.includes(level)) ||
      levels.some((level) => !validDigest(manifest.workers[level]?.manifest) || !manifest.workers[level]?.proof) ||
      (squads !== undefined && (!squads || Object.keys(squads).length !== levels.length ||
        levels.some((level) => !validSquadWorld(squads[level]?.world) || !validSquadDirectory(squads[level]?.directory)))))
    throw Error('Invalid managed receipt bundle manifest.');
  const inputs = receiptPaths(join(bundle, 'world.sqlite'));
  for (const file of inputs) requireStandalone(file);
  const { provisionWorker } = await import('./worker.mjs');
  return createBundle(destination, [...protectivePaths(directory, config), bundle, game], async (output) => {
    const files = receiptPaths(join(output, 'world.sqlite'));
    const databases = [];
    try {
      for (const [index, file] of files.entries()) {
        await copyChecked(inputs[index], file, manifest.sqlite[index]);
        databases.push(openDatabase(file, index === 1 || (index === 0 && !squads)));
      }
      const managed = managedData(databases, { squadTracking: squads !== undefined });
      if (!managedSnapshot(databases[0]) || managed.worldId !== manifest.worldId || managed.workers.size !== levels.length ||
          levels.some((level) => !managed.workers.has(level))) throw Error('Managed receipt bundle identity does not match its databases.');
      const rebind = databases[2].prepare('UPDATE receipt_worker_boots SET root=? WHERE level=? AND root=?');
      const rebindSquad = managed.squads && databases[0].prepare(
        'UPDATE squad_workers SET directory=? WHERE directory=? AND level=? AND world=?');
      if (managed.squads && [...managed.squads.bindings].some(([level, binding]) =>
        binding.directory !== squads[level].directory || binding.world !== squads[level].world))
        throw Error('Managed squad bundle identity does not match its database.');
      const sourceWorkers = checkedDirectory(join(bundle, 'workers'));
      if (unused.some((level) => entry(join(sourceWorkers, level)))) throw Error('Unused managed map contains bundled state.');
      if (readdirSync(sourceWorkers).some(level => !managed.workers.has(level)))
        throw Error('Managed receipt bundle contains an unlisted worker directory.');
      for (const level of levels) {
        const source = checkedDirectory(join(sourceWorkers, level));
        if (entry(join(source, workerLock))) throw Error('Bundled managed worker still has a worker lock or checkpoint seal.');
      }
      for (const level of [...levels, ...unused]) {
        const worker = managed.workers.get(level);
        const root = provisionWorker(game, join(output, 'workers', level));
        const directory = managed.squads && squadDirectory(root);
        if (managed.squads?.retiredDirectories.has(directory)) throw Error('Fresh worker directory matches a retired managed squad identity.');
        if (!worker) continue;
        const squad = managed.squads?.bindings.get(level);
        await receiptWorkerFiles(checkedDirectory(join(sourceWorkers, level)), output, worker, managed.intents.get(level),
          { squad, adoption: managed.squads?.adoptions.get(squad?.world), expected: manifest.workers[level] });
        if (rebind.run(realpathSync(root), level, worker.root).changes !== 1)
          throw Error('Could not rebind the sealed worker to its fresh destination.');
        if (squad) {
          if (directory === squad.directory || rebindSquad.run(directory, squad.directory, level, squad.world).changes !== 1)
            throw Error('Could not rebind the managed squad world to its fresh worker directory.');
        }
      }
    } finally {
      for (const db of databases.reverse()) db.close();
    }
    writeManifest(join(output, 'managed-receipts-restored.json'), { version: 1, worldId: manifest.worldId, levels,
      unusedWorkers: unused, ...(squads && { squadTracking: true }) });
  });
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [command, path, ...extra] = process.argv.slice(2);
  try {
    const directory = dirname(script);
    if (path === '--with-managed-receipts' && command === 'backup' && extra.length === 1) {
      console.log(`Sealed managed receipt bundle saved to ${await backupManagedReceiptBundle(directory, extra[0])}`);
    } else if (path === '--with-managed-receipts' && command === 'restore' && extra.length === 3) {
      console.log(`Sealed managed receipt bundle restored to ${await restoreManagedReceiptBundle(directory, ...extra)}`);
    } else if (path === '--with-worker-saves' && command === 'backup' && extra.length === 1) {
      const output = await backupWorkerBundle(directory, extra[0]);
      console.log(`World and worker saves backed up to ${output}`);
      reportOmittedWorkers(output);
    } else if (path === '--with-worker-saves' && command === 'restore' && extra.length === 2) {
      const output = await restoreWorkerBundle(directory, ...extra);
      console.log(`World and worker saves restored to ${output}`);
      reportOmittedWorkers(output);
    } else if (path === '--with-worker-saves' || path === '--with-managed-receipts' || extra.length ||
      !['backup', 'restore'].includes(command) || (command === 'restore' && !path)) {
      throw Error([
        'Usage: backup.mjs backup [snapshot-path] | backup.mjs restore <snapshot-path>',
        '       backup.mjs backup --with-worker-saves <new-bundle-folder>',
        '       backup.mjs restore --with-worker-saves <bundle-folder> <new-private-folder>',
        '       backup.mjs backup --with-managed-receipts <new-bundle-folder>',
        '       backup.mjs restore --with-managed-receipts <bundle-folder> <new-private-folder> <closed-source-Game>',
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
