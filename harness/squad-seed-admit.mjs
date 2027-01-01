import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { openStoryWorld } from '../src/migration.mjs';
import { createPopulation } from '../src/population.mjs';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { checkNativeSeedRows, parseNativeSeedReceipt, planNativeSeed } from './squad-seed-native.mjs';
import { deriveSquadSeedReplay } from './squad-seed-replay.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const darkscape = 'k01_darkscape', garbage = 'l02_garbage';
const archivedName = 'casualty-authority.sqlite';
const subdirs = { retired: 'cordon-worker', independent: 'garbage-worker', receiver: join('owner-descendant', 'garbage-worker') };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const demand = (value, message) => { if (!value) throw Error(message); };
const same = (a, b) => a?.level === b?.level && a?.world === b?.world;
const sorted = list => [...list].sort();
const entry = path => lstatSync(path, { throwIfNoEntry: false });
const manifest = (root, level) => join(root, 'appdata', 'zonem_saves', `zonem-${level}.json`);
const io = (root, name) => join(root, 'appdata', 'zonem', name + '.txt');
const staysWithin = (root, leaf) => {
  const path = relative(root, leaf);
  return path && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
};

function regular(path, maximum) {
  const before = lstatSync(path);
  demand(before.isFile() && before.size > 0 && before.size <= maximum && relative(realpathSync(path), path) === '',
    'Expected a bounded regular archive artifact');
  const bytes = readFileSync(path), after = lstatSync(path);
  demand(bytes.length === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ino === before.ino,
    'Archive artifact changed while reading');
  return bytes;
}

const text = (path, limit = 64 * 1024) => regular(path, limit).toString('utf8');
const readManifest = (root, level) => JSON.parse(text(manifest(root, level)));

function closedDatabase(path) {
  demand(entry(path)?.nlink === 1 && !['-wal', '-shm', '-journal'].some(ext => entry(path + ext)), 'Expected a closed original authority database');
  return regular(path, 4 * 1024 * 1024);
}

function pair(directory, level, data) {
  demand(typeof data?.stem === 'string' && new RegExp(`^zonem_${level}_[a-f0-9]{32}$`).test(data.stem), 'Unexpected retained save name');
  for (const [extension, expected] of [['.scop', data], ['.scoc', data.companion]]) {
    const bytes = regular(join(directory, 'appdata', 'zonem_saves', data.stem + extension), 16 * 1024 * 1024);
    demand(bytes.length === expected?.size && hash(bytes) === expected.sha256, 'Retained save fingerprint changed');
  }
  return { stem: data.stem, native: data.sha256, marshal: data.companion.sha256 };
}

function directoryKey(path) {
  const value = lstatSync(path, { bigint: true });
  demand(value.isDirectory() && value.ino > 0n && value.birthtimeNs > 0n && relative(realpathSync(path), path) === '', 'Expected a real worker directory');
  return [value.dev, value.ino, value.birthtimeNs].join(':');
}

function archiveEvidence(cohortRoot, nativeRoot) {
  const report = JSON.parse(text(join(cohortRoot, 'report.json'), 1024 * 1024));
  const native = JSON.parse(text(join(nativeRoot, 'report.json'), 1024 * 1024));
  const proof = deriveSquadSeedReplay(report), plan = planNativeSeed(report);
  const database = join(cohortRoot, archivedName), bytes = closedDatabase(database);
  const observedCopy = join(nativeRoot, 'archive-authority.sqlite');
  // The native run left a read-only SQLite connection's zero-length WAL and
  // shared memory. Verify its main bytes only and open neither archive database.
  demand((entry(observedCopy + '-wal')?.size ?? 0) === 0 && !entry(observedCopy + '-journal') &&
    hash(bytes) === native.archiveDatabase && hash(regular(observedCopy, 4 * 1024 * 1024)) === native.archiveDatabase,
    'Native capture did not use the archived authority database');
  const bridge = join(nativeRoot, 'bridge'), receiver = join(nativeRoot, 'darkscape');
  const boot = native.native?.epoch, bridgeBoot = native.bridge?.epoch;
  const owner = proof.destination.worker;
  const originalRoots = Object.fromEntries(Object.entries(subdirs).map(([role, sub]) => [role, join(cohortRoot, sub)]));
  demand(native.outcome === 'canonical-native-rows-observed' && native.scope === 'private-native-worker-rows' &&
    native.authorityAdmission === 'not-attempted' && native.restoreBindings === true && native.native.canonical === true &&
    native.initialNative?.epoch === boot && /^[0-9]{29}$/.test(boot) && /^[0-9]{29}$/.test(bridgeBoot) && bridgeBoot !== boot &&
    relative(proof.source.root, originalRoots.retired) === '' && relative(proof.destination.root, originalRoots.receiver) === '' &&
    text(join(originalRoots.retired, '.zonem-host.lock'), 512) === squadCheckpointSeal(proof.source) &&
    ![bridge, receiver, originalRoots.receiver].some(root => entry(join(root, '.zonem-host.lock'))), 'Expected a stopped native capture with archived custody');
  for (const [root, level, epoch] of [[bridge, garbage, bridgeBoot], [receiver, darkscape, boot]]) {
    demand(text(io(root, 'worker-level'), 64) === level + '\n' && text(io(root, 'worker-epoch'), 64) === epoch + '\n', 'Archived worker marker changed');
  }
  const arm = /^([a-f0-9]{32}) ([0-9]{29})\n$/.exec(text(io(receiver, 'squad-seed-native-arm'), 128));
  demand(arm?.[2] === boot && text(io(receiver, 'squad-seed-native-restore'), 128) === arm[0] &&
    text(io(bridge, 'squad-seed-native-arm'), 128) === `${arm[1]} ${bridgeBoot}\n` &&
    text(io(bridge, 'squad-seed-native-export'), 128) === `${arm[1]} ${bridgeBoot}\n` && native.bridge.exported?.exported &&
    native.bridge.exported.level === darkscape && native.bridge.returned?.level === garbage, 'Bridge or native restoration receipt is missing');

  const old = readManifest(originalRoots.receiver, garbage), went = readManifest(bridge, garbage), arrived = readManifest(receiver, darkscape);
  const fingerprint = pair(originalRoots.receiver, garbage, old);
  demand(isDeepStrictEqual(fingerprint, proof.destination.generation) && isDeepStrictEqual(pair(bridge, garbage, went.previous), fingerprint) &&
    arrived.previous?.stem === `zonem_${darkscape}_${arm[1]}` &&
    isDeepStrictEqual(pair(bridge, darkscape, arrived.previous), pair(receiver, darkscape, arrived.previous)) &&
    text(io(receiver, 'worker-saved'), 128) === `${arrived.stem} marshal\n`, 'Archived owner and native capture generations do not match');
  const finalGeneration = pair(receiver, darkscape, arrived);
  const sidecar = parseNativeSeedReceipt(text(io(receiver, 'squad-seed-native-out'), 4096), plan, arm[1], boot);
  demand(sidecar?.level === darkscape && sidecar.actor === native.bridge.actor && sidecar.missing === 0 && native.native.snapshots?.length === 2,
    'Missing final native cohort observer evidence');
  const frames = native.native.snapshots.map((capture, i) => {
    const raw = text(join(nativeRoot, `population-native-${i + 1}.txt`), 2 * 1024 * 1024);
    const checked = checkNativeSeedRows(raw, plan, sidecar, boot, true);
    demand(checked?.sequence === capture.sequence && isDeepStrictEqual(checked.evidence, capture.evidence) &&
      isDeepStrictEqual(capture.members, sidecar.members) && capture.observerSequence <= sidecar.sequence,
      'Captured squad-v1 mailbox does not match its native observer');
    return { raw, ...checked, sha256: hash(raw), observerSequence: capture.observerSequence };
  });
  demand(frames[1].sequence > frames[0].sequence && frames[1].observerSequence > frames[0].observerSequence &&
    frames[1].raw === text(io(receiver, 'population-out'), 2 * 1024 * 1024), 'Expected two advancing frames and the retained last genuine mailbox');
  return { bytes, database, originalRoots, proof, plan, boot, frames, owner, fingerprint, finalGeneration };
}

function rebindArchived(path, evidence, dirs) {
  const { proof, originalRoots } = evidence;
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN IMMEDIATE');
    const [move, ...more] = db.prepare('SELECT * FROM squad_world_checkpoint_moves').all();
    const { source, destination } = proof;
    demand(!more.length && move?.source_world === source.worker.world && move.destination_world === destination.worker.world &&
      move.source_native === source.generation.native && move.source_marshal === source.generation.marshal &&
      move.destination_native === destination.generation.native && move.destination_marshal === destination.generation.marshal &&
      move.first_seq === destination.first.sequence && move.last_seq === destination.last.sequence &&
      db.prepare('SELECT count(*) AS count FROM squad_authority').get().count === 2,
      'Archived database does not record the original whole-cohort adoption');
    const update = db.prepare('UPDATE squad_workers SET directory = ? WHERE directory = ? AND world = ? AND level = ?');
    for (const [role, worker] of Object.entries(proof.byRole))
      demand(update.run(directoryKey(dirs[role]), directoryKey(originalRoots[role]), worker.world, worker.level).changes === 1,
        'Archived worker directory binding differs');
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally { db.close(); }
}

function withAuthority(path, visit) {
  const authority = openSquadAuthority(path);
  try { return visit(authority); } finally { authority.close(); }
}

function archivedAuthority(path, evidence) {
  const { proof, owner } = evidence;
  return withAuthority(path, authority => proof.source.squads.map(({ squad, revision, dead }) => {
    const state = authority.observeRoster(squad.id, owner, []);
    const stale = [proof.byRole.retired, proof.byRole.independent].every(worker => authority.revision(squad.id, worker) === undefined);
    demand(stale && same(state?.owner, owner) && state?.revision === revision + 1 && isDeepStrictEqual(sorted(state.dead), sorted(dead)) &&
      state.squad.commander === squad.commander && isDeepStrictEqual(sorted(state.squad.members), sorted(squad.members)), 'Archived ownership or casualty changed');
    return { group: squad.id, ownerLevel: owner.level, revision: state.revision, dead: sorted(state.dead), recordedStaleAuthoritiesDenied: stale };
  }));
}

export function inspectAdmission(world, directory, worker, epoch, frames, wanted) {
  const { squadBinding } = world.forWorker(worker.level, directory, epoch);
  const registry = squadBinding.registry, handle = registry.attach(worker.level);
  const population = createPopulation(worker.level, { project: rows => registry.project(handle, rows), isCurrent: row => registry.isCurrent(handle, row) });
  try {
    demand(handle.world === worker.world && worker.level === darkscape, 'Replay worker does not have the expected Darkscape identity');
    return frames.map(({ raw, sequence, evidence }, i) => {
      const now = i + 1, known = new Set(evidence.map(row => row.lifetime));
      demand(squadBinding.ingest(population, raw, now) && population.ready(now), 'Production publication rejected the whole native frame');
      const rows = raw.slice(0, -5).split('\n').slice(1).map(line => line.split(/[ \t]+/));
      const ordinary = rows.filter(row => row.at(-1) === 'squad=-' && !row.some(field => field.startsWith('story=')));
      const story = rows.filter(row => row.some(field => field.startsWith('story=')));
      const present = rows.filter(row => known.has(row[1]) && population.get(row[1], now));
      const targetEdges = rows.filter(row => row[10] !== '-' && row[10] !== 'actor');
      const incoming = targetEdges.filter(row => known.has(row[10]));
      const withheldTargets = incoming.filter(row => population.get(row[1], now)?.target === '-').length;
      const targetEdgesPreserved = targetEdges.filter(row => population.get(row[1], now)?.target === row[10]).length;
      for (const row of targetEdges) {
        const current = population.get(row[1], now);
        demand(!current || current.target === (population.get(row[10], now) ? row[10] : '-'), 'Projection retained a dangling target or lost a visible target');
      }
      const ordinaryPublished = ordinary.filter(row => population.get(row[1], now)).length;
      const storyPublished = story.filter(row => population.get(row[1], now)).length;
      const corpses = present.filter(row => population.get(row[1], now).hp === 0).length;
      demand(present.length === wanted && ordinaryPublished === ordinary.length && ordinaryPublished > 0 && corpses === (wanted ? 1 : 0) &&
        (wanted || withheldTargets === incoming.filter(row => population.get(row[1], now)).length), 'Unexpected tracked, ordinary, corpse or target admission');
      for (const row of rows.filter(row => known.has(row[1]))) {
        const [ , id, x, y, z] = row;
        const visible = population.view({ x: Number(x), y: Number(y), z: Number(z), level: worker.level }, now).find(item => item.id === id);
        demand(Boolean(visible) === Boolean(wanted) && (!visible || !Object.hasOwn(visible, 'storyKey')), 'Client-shaped view disagrees with authority lookup');
      }
      return { sequence, trackedPublished: present.length, corpses, ordinaryPublished, storyPublished, targetEdges: targetEdges.length,
        targetEdgesPreserved, incomingTrackedTargets: incoming.length, withheldTargets };
    });
  } finally { registry.detach(handle); }
}

function stage(path, seed, directory, worker, evidence, wanted) {
  const world = openStoryWorld(path, { squadTracking: true, ...(seed && { squadSeed: seed }) });
  try { return inspectAdmission(world, directory, worker, evidence.boot, evidence.frames, wanted); }
  finally { world.close(); }
}

function assertTransferState(archive, fresh, reservation) {
  for (const [path, moves, pending] of [[archive, 1, reservation], [fresh, 0, undefined]]) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      demand(db.prepare('SELECT count(*) AS count FROM squad_world_checkpoint_moves').get().count === moves &&
        (!pending || db.prepare('SELECT 1 FROM squad_world_checkpoint_blocked WHERE world = ?').get(pending.world)),
        'Replay changed the checkpoint transfer state');
    } finally { db.close(); }
  }
}

export function runSquadSeedAdmission({ cohort, native, work }) {
  const localRoot = realpathSync(local), requested = resolve(work);
  const directory = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  cohort = realpathSync(cohort);
  native = realpathSync(native);
  const roots = [cohort, native, directory];
  demand(roots.every(root => staysWithin(localRoot, root)) && new Set(roots).size === 3 &&
    roots.every(root => roots.every(other => !staysWithin(root, other))), 'Use separate archive, capture and new output paths under .local');
  const evidence = archiveEvidence(cohort, native);
  const { proof, bytes, owner, fingerprint } = evidence;
  mkdirSync(directory);
  const archived = join(directory, 'archived-authority.sqlite'), fresh = join(directory, 'fresh-authority.sqlite');
  writeFileSync(archived, bytes, { flag: 'wx', mode: 0o600 });
  const dirs = Object.fromEntries([...Object.keys(subdirs), 'reserved', 'fresh'].map(role => {
    const path = join(directory, role);
    mkdirSync(path);
    return [role, path];
  }));
  rebindArchived(archived, evidence, dirs);
  const before = archivedAuthority(archived, evidence);
  openStoryWorld(archived, { squadTracking: true, squadSeed: proof.seed }).close();
  writeFileSync(join(dirs.reserved, '.zonem-host'), 'ZoneM host worker\n', { flag: 'wx' });
  const reserved = withAuthority(archived, authority => authority.reserveCheckpointDestination({
    source: { worker: owner, generation: fingerprint }, level: darkscape, root: dirs.reserved,
  }));
  demand(reserved, 'Could not reserve the inert replay worker');
  const archiveSeed = { ...proof.seed, branches: [...proof.seed.branches, reserved] };
  const archivedRefusal = stage(archived, archiveSeed, dirs.reserved, reserved, evidence, 0);
  const archivedReopened = stage(archived, undefined, dirs.reserved, reserved, evidence, 0);
  demand(isDeepStrictEqual(archivedRefusal, archivedReopened) && isDeepStrictEqual(before, archivedAuthority(archived, evidence)),
    'Archive-backed rehearsal altered ownership or changed on reopen');

  const worker = withAuthority(fresh, authority => {
    const owner = authority.worker(darkscape, dirs.fresh);
    for (const { squad } of proof.cohorts) authority.register(squad, owner);
    return owner;
  });
  const freshSeed = { ...proof.seed, branches: [worker] };
  const freshAdmission = stage(fresh, freshSeed, dirs.fresh, worker, evidence, 3);
  const freshReopened = stage(fresh, undefined, dirs.fresh, worker, evidence, 3);
  const newAuthority = withAuthority(fresh, authority => proof.source.squads.map(({ squad, dead }, i) => {
    const state = authority.observeRoster(squad.id, worker, []);
    demand(same(state?.owner, worker) && state.revision === (i === 0 ? 2 : 1) && isDeepStrictEqual(sorted(state.dead), sorted(dead)),
      'Fresh authority did not record the native death exactly once');
    return { group: squad.id, ownerLevel: worker.level, revision: state.revision, dead: sorted(state.dead) };
  }));
  assertTransferState(archived, fresh, reserved);
  demand(isDeepStrictEqual(freshAdmission, freshReopened) && closedDatabase(evidence.database).equals(bytes),
    'Fresh decisions changed on reopen or the archived database changed');
  for (const [i, frame] of evidence.frames.entries())
    demand(hash(regular(join(native, `population-native-${i + 1}.txt`), 2 * 1024 * 1024)) === frame.sha256, 'Original capture bytes changed');
  const report = { outcome: 'original-native-bytes-projected', ownershipTransferAttempted: false, archiveReservation: 'pending',
    captureEpoch: evidence.boot, capture: evidence.frames.map(({ sequence, observerSequence, sha256 }) => ({ sequence, observerSequence, sha256 })),
    captureGeneration: evidence.finalGeneration, archivedAuthority: before, archivedRefusal, archivedReopened,
    freshAuthority: newAuthority, freshAdmission, freshReopened };
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return report;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { cohort: { type: 'string', default: join(local, 'cohort330') },
      native: { type: 'string', default: join(local, 'seed376') }, work: { type: 'string' } } });
    demand(values.work, 'Use --work NEW_LOCAL_DIRECTORY');
    const result = runSquadSeedAdmission(values);
    console.log(`${result.outcome}. Report: ${join(resolve(values.work), 'report.json')}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
