import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { backupManagedReceiptBundle, restoreManagedReceiptBundle } from '../dedicated/backup.mjs';
import { run } from '../dedicated/server.mjs';
import { provisionWorker } from '../dedicated/worker.mjs';
import { openStoryWorld } from '../src/migration.mjs';
import { createSquadPublication } from '../src/squad-publication.mjs';
import { attachSquadPopulation } from './squad-publication.mjs';
import { enrolledSquad } from './squad-roster-live.mjs';

const level = 'l01_escape';
const usage = 'Usage: node harness/managed-receipt-backup-live.mjs --live --source CLOSED_GAME --root NEW_DIR --port LOOPBACK_PORT';
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const worldPath = (root) => join(root, 'world.sqlite');
const mailbox = (worker) => join(worker, 'appdata', 'zonem');
const fingerprint = (text) => createHash('sha256').update(text).digest('hex');

function requireEvidence(condition, message) {
  if (!condition) throw Error(message);
}

function read(path, limit = 4096) {
  try {
    const info = entry(path);
    if (!info) return;
    requireEvidence(info.isFile() && info.size <= limit, 'Invalid private trial file');
    const data = readFileSync(path, 'utf8');
    if (Buffer.byteLength(data) <= limit) return data;
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
  }
}

function allocate(sourcePath, rootPath) {
  const source = realpathSync(sourcePath);
  requireEvidence(entry(source)?.isDirectory() && !entry(join(source, '.zonem-host.lock')) &&
    !entry(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')), 'Use a closed disposable source Game');
  const requested = resolve(rootPath), parent = dirname(requested);
  const root = join(realpathSync(parent), relative(parent, requested));
  const suffix = relative(source, root);
  requireEvidence(suffix && (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)),
    'Place the trial outside the source Game');
  mkdirSync(root, { mode: 0o700 });
  return { source, root };
}

function configure(directory, workerPath, port, enrollment) {
  writeFileSync(join(directory, 'server.cfg'), ['name=Managed receipt backup trial', 'host=127.0.0.1', `port=${port}`,
    'database=world.sqlite', `simulationGame=${workerPath}`, 'nativeLootReceipts=true', 'persistSimulation=true',
    'persistCharacters=true', 'squadTracking=true', `squadEnrollment=${enrollment}`, 'bannedFile=', ''].join('\n'),
  { flag: 'wx', mode: 0o600 });
  // No client uses this unshared synthetic account. No source credentials are read.
  writeFileSync(join(directory, 'accounts.json'), JSON.stringify({ trial: randomBytes(32).toString('hex') }) + '\n',
    { flag: 'wx', mode: 0o600 });
}

function workerIdentity(db, worker) {
  const root = realpathSync(worker);
  const stat = lstatSync(root, { bigint: true });
  const directory = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
  requireEvidence(stat.isDirectory() && stat.ino !== 0n && stat.birthtimeNs > 0n, 'Invalid private worker directory identity');
  const records = db.prepare('SELECT directory, level, world FROM squad_workers').all();
  requireEvidence(records.length === 1 && records[0].directory === directory && records[0].level === level &&
    /^[a-f0-9]{32}$/.test(records[0].world), 'Expected exactly one stable squad world for this worker directory');
  return { level, world: records[0].world, directory };
}

// Read-only adapter for observing the production projector. It cannot enroll
// squads, register worker worlds or apply casualties while the server is live.
function observeAuthority(db) {
  const inspectRow = db.prepare(`SELECT roster, owner_level, owner_world, revision, lease
    FROM squad_authority WHERE id=?`);
  const deathsFor = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id=?');
  function inspect(id) {
    const row = inspectRow.get(id);
    if (row && row.lease === null) return { squad: JSON.parse(row.roster), revision: row.revision,
      owner: { level: row.owner_level, world: row.owner_world } };
  }
  function revision(id, owner) {
    const state = inspect(id);
    if (state?.owner.level === owner.level && state.owner.world === owner.world) return state.revision;
  }
  return { inspect, revision, observeRoster(id, owner, deaths) {
    const state = inspect(id);
    if (deaths.length || !state || state.owner.level !== owner.level || state.owner.world !== owner.world || deathsFor.get(id)) return;
    return { squad: state.squad, revision: state.revision, dead: new Set() };
  } };
}

function sameSquad(first, second) {
  const a = first.roster, b = second.roster;
  return a.id === b.id && a.commander === b.commander && a.members.length === b.members.length &&
    a.members.every((tag, index) => tag === b.members[index]) && first.native.leader === second.native.leader &&
    first.native.ids.every((id, index) => id === second.native.ids[index]);
}

async function observe(directory, worker, { enrollment, baseline, timeoutMs, signal }) {
  const db = new DatabaseSync(worldPath(directory), { readOnly: true, timeout: 250 });
  let population;
  try {
    const owner = workerIdentity(db, worker);
    const epoch = /^([0-9]{29})\n$/.exec(read(join(mailbox(worker), 'worker-epoch.txt'), 30) ?? '')?.[1];
    const squadEpoch = read(join(mailbox(worker), 'squad-epoch.txt'), 30);
    requireEvidence(epoch && squadEpoch === epoch + '\n', 'Managed squad epoch does not match the worker boot');
    const enrollPath = join(mailbox(worker), 'squad-enroll.txt');
    const request = read(enrollPath, 55);
    const prefix = enrollment ? new RegExp(`^${epoch} ([a-f0-9]{24})\\n$`).exec(request ?? '')?.[1] : baseline?.roster.id;
    requireEvidence(prefix && (enrollment || !entry(enrollPath)), 'Unexpected native squad enrollment policy');
    if (baseline) requireEvidence(owner.world === baseline.owner.world && owner.directory !== baseline.owner.directory &&
      epoch !== baseline.epoch, 'Restored worker did not retain the original world in a new directory and boot');
    const authority = observeAuthority(db);
    population = attachSquadPopulation(createSquadPublication({ authority }), { ...owner, epoch });
    const deadline = performance.now() + timeoutMs;
    let first = baseline, firstSequence;
    do {
      signal.throwIfAborted();
      requireEvidence(entry(join(worker, '.zonem-host.lock')) && !entry(join(mailbox(worker), 'worker-error.txt')),
        'Managed worker stopped or reported an error during the trial');
      const raw = read(join(mailbox(worker), 'population-out.txt'), 4 * 1024 * 1024);
      const now = performance.now();
      if (raw && population.ingest(raw, now)) {
        const candidate = enrolledSquad(raw, population, now, authority, owner, first?.roster.id ?? prefix);
        if (candidate) {
          if (first) requireEvidence(sameSquad(first, candidate), 'Stock squad roster, commander or native IDs changed');
          first ??= candidate;
          const sequence = Number(raw.slice(0, raw.indexOf(' ')));
          if (firstSequence !== undefined && sequence > firstSequence)
            return { owner, epoch, firstSequence, sequence, ...candidate };
          firstSequence = sequence;
        }
      }
      await delay(100, undefined, { signal });
    } while (performance.now() < deadline);
    throw Error('Timed out waiting for advancing frames of the registered three-member stock squad');
  } finally { try { population?.close(); } finally { db.close(); } }
}

function sealed(directory, root, observed) {
  requireEvidence(!entry(join(root, '.zonem-host.lock')), 'Managed worker lock survived shutdown');
  const db = new DatabaseSync(`${worldPath(directory)}.native-receipt-boots.sqlite`, { readOnly: true });
  try {
    const row = db.prepare('SELECT root, epoch, shutdown_hash FROM receipt_worker_boots WHERE level=?').get(level);
    const text = read(join(root, 'appdata', 'zonem_saves', `zonem-${level}.json`));
    const manifest = text && JSON.parse(text);
    requireEvidence(row?.root === realpathSync(root) && row.epoch === observed.epoch && manifest?.companion &&
      row.shutdown_hash === fingerprint(text) && read(join(mailbox(root), 'worker-saved.txt'), 96) === `${manifest.stem} marshal\n`,
    'Managed shutdown did not seal the observed worker epoch');
    return { stem: manifest.stem, shutdownHash: row.shutdown_hash };
  } finally { db.close(); }
}

function seedFingerprint(directory) {
  const db = new DatabaseSync(worldPath(directory), { readOnly: true, timeout: 250 });
  try {
    const schema = db.prepare("SELECT type FROM main.sqlite_schema WHERE name='squad_seed_fence'").get();
    if (!schema) return;
    requireEvidence(schema.type === 'table', 'Invalid stored squad seed table');
    const rows = db.prepare(`SELECT slot, version, CASE WHEN length(CAST(catalogue AS BLOB)) <= ?
      THEN catalogue END AS catalogue FROM main.squad_seed_fence LIMIT 2`).all(16 * 1024 * 1024);
    const [row] = rows;
    requireEvidence(rows.length === 1 && row.slot === 1 && row.version === 1 && typeof row.catalogue === 'string',
      'Invalid stored squad seed metadata');
    return fingerprint(row.catalogue);
  } finally { db.close(); }
}

function verifySeed(directory, expected) {
  const actual = seedFingerprint(directory);
  requireEvidence(actual === expected, 'Stored squad seed catalogue changed across backup or restore');
  if (!actual) return;
  // Reuse normal managed startup validation in the stopped disposable world.
  // Bundle files are only opened read-only and never passed to openStoryWorld.
  const story = openStoryWorld(worldPath(directory), { squadTracking: true });
  story.close();
  requireEvidence(seedFingerprint(directory) === expected, 'Story-world reopen changed the stored squad seed catalogue');
}

export async function runManagedReceiptBackupLive({ live, source: sourcePath, root: rootPath, port }, {
  start = run, timeoutMs = 120_000, signal = new AbortController().signal,
} = {}) {
  if (live !== true || !sourcePath || !rootPath || !Number.isSafeInteger(port) || port < 1024 || port > 65535)
    throw Error(usage);
  requireEvidence(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'Invalid native trial observation timeout');
  signal = AbortSignal.any([signal, AbortSignal.timeout(600_000)]);
  signal.throwIfAborted();
  const { source, root } = allocate(sourcePath, rootPath);
  const original = join(root, 'original'), originalWorker = join(original, 'worker');
  const bundle = join(root, 'sealed-bundle'), restored = join(root, 'restored');
  const restoredWorker = join(restored, 'workers', level);
  const report = { passed: false, steps: [] };
  async function session(directory, worker, options) {
    signal.throwIfAborted();
    const app = await start(directory);
    try { return await observe(directory, worker, { ...options, signal, timeoutMs }); }
    finally { await app.stop(); }
  }
  try {
    mkdirSync(original);
    provisionWorker(source, originalWorker);
    configure(original, 'worker', port, true);
    report.original = await session(original, originalWorker, { enrollment: true });
    report.originalSeal = sealed(original, originalWorker, report.original);
    report.steps.push('original enrolled and sealed');
    const seed = seedFingerprint(original);
    verifySeed(original, seed);
    if (seed) report.seedCatalogueSha256 = seed;
    signal.throwIfAborted();
    await backupManagedReceiptBundle(original, bundle);
    const manifest = JSON.parse(read(join(bundle, 'bundle.json'), 65536));
    const binding = manifest.squadWorkers?.[level];
    requireEvidence(binding?.world === report.original.owner.world && binding.directory === report.original.owner.directory &&
      manifest.workers[level].manifest.sha256 === report.originalSeal.shutdownHash, 'Bundle does not match the original sealed squad world');
    requireEvidence(seedFingerprint(bundle) === seed, 'Stored squad seed catalogue changed in the sealed bundle');
    report.steps.push('sealed bundle verified');
    signal.throwIfAborted();
    await restoreManagedReceiptBundle(original, bundle, restored, source);
    const status = JSON.parse(read(join(restored, 'managed-receipts-restored.json')));
    requireEvidence(status.squadTracking && status.worldId === manifest.worldId, 'Restore changed the server world identity');
    report.worldId = status.worldId;
    verifySeed(restored, seed);
    configure(restored, `workers/${level}`, port, false);
    report.restored = await session(restored, restoredWorker, { enrollment: false, baseline: report.original });
    report.restoredSeal = sealed(restored, restoredWorker, report.restored);
    requireEvidence(report.restoredSeal.shutdownHash !== report.originalSeal.shutdownHash &&
      sealed(original, originalWorker, report.original).shutdownHash === report.originalSeal.shutdownHash,
    'Restored worker must commit a new generation and leave the original seal intact');
    requireEvidence(seedFingerprint(original) === seed && seedFingerprint(restored) === seed,
      'Using the restored worker changed the stored squad seed catalogue');
    report.steps.push('restored roster verified and sealed');
    report.passed = true;
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally { writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, root: { type: 'string' },
    port: { type: 'string' } } });
  if (!values.live || !values.source || !values.root || !values.port || !/^[0-9]+$/.test(values.port)) throw Error(usage);
  if (process.platform !== 'win32') throw Error('The native managed receipt backup trial requires Windows');
  const report = await runManagedReceiptBackupLive({ ...values, port: Number(values.port) });
  console.log(`Verified managed squad backup and restore in ${report.restored.epoch}. Report: ${join(values.root, 'report.json')}`);
}
