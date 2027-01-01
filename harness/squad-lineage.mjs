import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { deriveSquadSeedReplay } from './squad-seed-replay.mjs';
import { lineageObservation } from './squad-lineage-observation.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const cordon = 'l01_escape', garbage = 'l02_garbage', darkscape = 'k01_darkscape';
const tag = /^[0-9a-f]{32}$/;
const hex = /^[0-9a-f]{64}$/;
const epoch = /^[0-9]{29}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const demand = (value, message) => { if (!value) throw Error(message); };
const equivalent = (a, b) => a?.level === b?.level && a?.world === b?.world;
const canonical = squad => ({ id: squad.id, commander: squad.commander, members: [...squad.members].sort() });
const entry = path => lstatSync(path, { throwIfNoEntry: false });

export function lineageBaseline(report) {
  const proof = deriveSquadSeedReplay(report);
  const primary = report.original, auxiliary = report.cohort.original;
  demand(primary.squad.map === darkscape && auxiliary.squad.map !== darkscape, 'Expected the Darkscape casualty and separate intact stock cohort');
  return { primary, auxiliary, deadId: proof.deadId, successor: proof.currentCommander,
    predecessor: proof.source.worker, adopted: proof.destination.worker, adoptedEpoch: proof.destination.epoch,
    origin: proof.destination.generation, cohorts: proof.source.squads.map(({ squad, revision, dead }) =>
      ({ squad: canonical(squad), revision: revision + 1, dead: [...dead].sort() })) };
}

function generation(value, level) {
  const { stem, native, marshal } = value ?? {};
  demand(typeof stem === 'string' && stem.startsWith(`zonem_${level}_`) && tag.test(stem.slice(`zonem_${level}_`.length)) &&
    typeof native === 'string' && hex.test(native) && typeof marshal === 'string' && hex.test(marshal) && native !== marshal,
    'Invalid stopped generation fingerprint');
  return { stem, native, marshal };
}

function verifyHead(db, baseline) {
  const { predecessor, adopted, adoptedEpoch, origin, cohorts } = baseline;
  const row = db.prepare(`SELECT m.*, from_worker.level AS from_level, to_worker.level AS to_level
    FROM squad_world_checkpoint_moves AS m JOIN squad_workers AS from_worker ON from_worker.world = m.source_world
      JOIN squad_workers AS to_worker ON to_worker.world = m.destination_world WHERE m.destination_world = ?`).get(adopted.world);
  demand(row?.from_level === cordon && row.to_level === garbage && row.source_world === predecessor.world &&
    row.destination_epoch === adoptedEpoch && row.destination_stem === origin.stem && row.destination_native === origin.native &&
    row.destination_marshal === origin.marshal && !db.prepare('SELECT 1 FROM squad_world_checkpoint_blocked WHERE world = ?').get(adopted.world),
    'Garbage is not the recorded adopted head of this lineage');
  const owner = db.prepare('SELECT id, roster, revision, lease, owner_level FROM squad_authority WHERE owner_world = ? ORDER BY id').all(adopted.world);
  const previous = db.prepare('SELECT squad_id, roster, revision, dead FROM squad_world_checkpoint_squads WHERE source_world = ? ORDER BY squad_id').all(predecessor.world);
  const deaths = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
  demand(owner.length === cohorts.length && previous.length === cohorts.length && cohorts.length === 2 && cohorts.every(({ squad, revision, dead }) => {
    const current = owner.find(item => item.id === squad.id), committed = previous.find(item => item.squad_id === squad.id);
    return current?.owner_level === garbage && current.lease === null && current.revision === revision && committed?.revision === revision &&
      isDeepStrictEqual(JSON.parse(current.roster), canonical(squad)) && committed.roster === current.roster &&
      isDeepStrictEqual(JSON.parse(committed.dead), dead) && isDeepStrictEqual(deaths.all(squad.id).map(item => item.member_id), dead);
  }), 'Garbage no longer owns the exact adopted roster, revisions and deaths');
}

function samples(node, baseline, level) {
  const saved = generation(node.generation, level);
  demand(typeof node.root === 'string' && isAbsolute(node.root) && typeof node.epoch === 'string' && epoch.test(node.epoch) &&
    node.worker?.level === level && typeof node.worker.world === 'string' && tag.test(node.worker.world) &&
    node.observations?.frames?.length === 2 && isDeepStrictEqual(node.observations.generation, saved),
    'Expected two cold observations bound to this stopped generation');
  const measured = node.observations.frames.map(raw => lineageObservation(raw, baseline, { level, epoch: node.epoch }));
  const [first, last] = measured;
  demand(['sequence', 'primaryInventorySequence', 'auxiliaryInventorySequence'].every(name => last[name] > first[name]) &&
    first.primary === last.primary && first.auxiliary === last.auxiliary, 'Native observations did not advance or durable state drifted');
  return { saved, first, last };
}

/** Build adoption proofs from raw native probe receipts supplied by the trusted controller. */
export function buildStoppedLineage({ baseline, source, destination }) {
  demand(source?.state === 'retired' && destination?.state === 'verified-cold' && equivalent(source.worker, baseline.adopted) &&
    source.worker.world !== destination.worker.world && destination.worker.world !== baseline.predecessor.world &&
    source.epoch !== destination.epoch && source.epoch !== baseline.adoptedEpoch && destination.epoch !== baseline.adoptedEpoch &&
    source.root !== destination.root, 'Second handoff requires the adopted Garbage owner and a distinct fresh Darkscape receiver');
  const from = samples(source, baseline, garbage), to = samples(destination, baseline, darkscape);
  demand(isDeepStrictEqual(from.saved, baseline.origin) && isDeepStrictEqual(destination.origin, from.saved) &&
    to.saved.native !== from.saved.native && from.last.primary === to.first.primary && from.last.auxiliary === to.first.auxiliary,
    'Stopped descendant does not preserve the adopted generation and the measured native cohort');
  const cohort = (sample, revisions) => baseline.cohorts.map(({ squad, dead, revision }, i) =>
    ({ squad, dead, evidence: i === 0 ? sample.primary : sample.auxiliary, ...(revisions && { revision }) }));
  return {
    source: { state: source.state, worker: source.worker, root: source.root, epoch: source.epoch, generation: from.saved, squads: cohort(from.last, true) },
    destination: { state: destination.state, worker: destination.worker, root: destination.root, epoch: destination.epoch, generation: to.saved,
      origin: from.saved, first: { epoch: destination.epoch, sequence: to.first.sequence, squads: cohort(to.first, false) },
      last: { epoch: destination.epoch, sequence: to.last.sequence, squads: cohort(to.last, false) } },
  };
}

/** Run only in the trusted private coordinator after both real workers have stopped and been sealed. */
export async function adoptStoppedLineage({ databasePath, baseline, source, destination }) {
  const proof = buildStoppedLineage({ baseline, source, destination });
  const database = realpathSync(databasePath);
  demand(entry(database)?.isFile() && entry(database).nlink === 1, 'Expected an existing private authority database');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    verifyHead(db, baseline);
    const reservation = db.prepare(`SELECT t.* FROM squad_world_checkpoint_targets AS t
      LEFT JOIN squad_world_checkpoint_moves AS m ON m.destination_world = t.world
      WHERE t.world = ? AND m.destination_world IS NULL`).get(destination.worker.world);
    const { stem, native, marshal } = proof.source.generation;
    demand(reservation?.source_world === source.worker.world && reservation.stem === stem && reservation.native === native && reservation.marshal === marshal,
      'No pending Darkscape reservation for the exact adopted Garbage generation');
  } finally { db.close(); }
  // The production adapter rechecks directory identity, exact seals, file
  // fingerprints, reservations, leases, deaths and revisions under its lock.
  const authority = openSquadAuthority(database);
  try { return await authority.adoptWorldCheckpoint(proof); }
  finally { authority.close(); }
}

function bounded(path, max) {
  const stat = entry(path);
  demand(stat?.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= max && relative(realpathSync(path), path) === '',
    'Expected a bounded private lineage artifact');
  const bytes = readFileSync(path), after = lstatSync(path);
  demand(bytes.length === stat.size && after.size === stat.size && after.ino === stat.ino && after.mtimeMs === stat.mtimeMs,
    'Lineage artifact changed while being read');
  return bytes;
}

function within(root, child) {
  const rem = relative(root, child);
  return rem !== '' && !isAbsolute(rem) && rem !== '..' && !rem.startsWith('..' + sep);
}

export function auditArchivedLineage({ cohort, native, work }) {
  const root = realpathSync(local), requested = resolve(work), parent = dirname(requested);
  work = join(realpathSync(parent), relative(parent, requested));
  cohort = realpathSync(cohort);
  native = realpathSync(native);
  const roots = [cohort, native, work];
  demand(new Set(roots).size === 3 && roots.every(path => within(root, path) && roots.every(other => !within(path, other))),
    'Use separate archived cohort, native capture and fresh work directories under .local');
  const archived = JSON.parse(bounded(join(cohort, 'report.json'), 1024 * 1024));
  const observed = JSON.parse(bounded(join(native, 'report.json'), 1024 * 1024));
  const baseline = lineageBaseline(archived);
  const origin = join(cohort, 'casualty-authority.sqlite');
  const closed = () => demand(!['-wal', '-shm', '-journal'].some(ext => entry(origin + ext)), 'Expected a closed original authority database');
  closed();
  const bytes = bounded(origin, 4 * 1024 * 1024);
  demand(observed.outcome === 'canonical-native-rows-observed' && observed.authorityAdmission === 'not-attempted' &&
    observed.archiveDatabase === hash(bytes), 'Native evidence does not belong to this archived authority');
  mkdirSync(work);
  const copy = join(work, 'archive-authority.sqlite');
  writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(copy, { readOnly: true });
  let reservations;
  try {
    verifyHead(db, baseline);
    reservations = db.prepare(`SELECT t.world FROM squad_world_checkpoint_targets AS t JOIN squad_workers AS w ON t.world = w.world
      WHERE t.source_world = ? AND w.level = ?`).all(baseline.adopted.world, darkscape).length;
  } finally { db.close(); }
  closed();
  demand(bounded(origin, 4 * 1024 * 1024).equals(bytes), 'Original authority changed during audit');
  const result = { outcome: 'archive-not-adoptable', owner: baseline.adopted.level, revisions: baseline.cohorts.map(row => row.revision),
    darkscapeReservations: reservations, captureSequences: observed.native.snapshots.map(frame => frame.sequence),
    blockers: [
      ...(reservations === 0 ? ['No Darkscape destination was reserved under the adopted Garbage authority before the capture.'] : []),
      'The capture provides no paired stopped-source and cold-receiver proof for that reservation.',
      'The native worker receipt does not include watched items and direct inventories for the complete cohort in those cold boots.',
    ] };
  writeFileSync(join(work, 'report.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { cohort: { type: 'string', default: join(local, 'cohort330') },
      native: { type: 'string', default: join(local, 'seed376') }, work: { type: 'string' } } });
    demand(values.work, 'Use --work NEW_LOCAL_DIRECTORY for a read-only archive audit');
    const result = auditArchivedLineage(values);
    console.log(`${result.outcome}. Report: ${join(resolve(values.work), 'report.json')}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
