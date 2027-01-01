import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { squadCheckpointSeal } from '../src/squad-authority.mjs';
import { deriveSquadSeedReplay } from './squad-seed-replay.mjs';
import { lineageBaseline } from './squad-lineage.mjs';
import { serializedCorpseAmmo } from './squad-lineage-serialized.mjs';
import { planNativeSeed } from './squad-seed-native.mjs';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const need = (value, message) => { if (!value) throw Error(message); };
export const entry = path => lstatSync(path, { throwIfNoEntry: false });
const levels = ['l01_escape', 'l02_garbage', 'k01_darkscape'];
const archiveDb = 'casualty-authority.sqlite';
const manifest = (root, level) => join(root, 'appdata', 'zonem_saves', `zonem-${level}.json`);
const tag = /^[0-9a-f]{32}$/;

function stamp(stat) { return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'); }

export function readStable(path, limit, optional = false) {
  try {
    const stat = entry(path);
    if (optional && (!stat || stat.size === 0)) return;
    need(stat?.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit && relative(realpathSync(path), path) === '',
      'Expected a bounded private checkpoint file');
    const bytes = readFileSync(path), after = entry(path);
    if (after && stamp(stat) === stamp(after) && bytes.length === stat.size) return { bytes, at: stat.mtimeMs };
    if (!optional) throw Error('Private checkpoint file changed while reading');
  } catch (error) {
    if (!optional || !['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

function validStem(stem, level) {
  const prefix = `zonem_${level}_`;
  return levels.includes(level) && typeof stem === 'string' && stem.startsWith(prefix) && tag.test(stem.slice(prefix.length));
}

export function readPair(root, level, stem) {
  need(validStem(stem, level), 'Unexpected handoff save stem');
  const folder = join(root, 'appdata', 'zonem_saves');
  const [native, marshal] = ['.scop', '.scoc'].map(ext => readStable(join(folder, stem + ext), 16 * 1024 * 1024).bytes);
  const generation = { stem, native: hash(native), marshal: hash(marshal) };
  need(generation.native !== generation.marshal, 'Native and Marshal saves are not distinct');
  return { generation, native, marshal };
}

export function committedPair(root, level, expected) {
  const data = JSON.parse(readStable(manifest(root, level), 8192).bytes);
  need(data?.version === 1 && data.level === level && data.stem === expected.stem &&
    data.sha256 === expected.native && data.companion?.sha256 === expected.marshal, 'The selected committed generation changed');
  const pair = readPair(root, level, data.stem);
  need(isDeepStrictEqual(pair.generation, expected) && pair.native.length === data.size && pair.marshal.length === data.companion.size,
    'Native or Marshal checkpoint hash differs from the selected manifest');
  return pair;
}

export function stagePair(root, level, pair) {
  const { generation, native, marshal } = pair;
  need(!entry(join(root, 'appdata')) && validStem(generation.stem, level) && hash(native) === generation.native &&
    hash(marshal) === generation.marshal, 'Expected a fresh directory and matching sealed save pair');
  const folder = join(root, 'appdata', 'zonem_saves');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, generation.stem + '.scop'), native, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(folder, generation.stem + '.scoc'), marshal, { flag: 'wx', mode: 0o600 });
  writeFileSync(manifest(root, level), JSON.stringify({ version: 1, level, stem: generation.stem, size: native.length, sha256: generation.native,
    companion: { size: marshal.length, sha256: generation.marshal } }) + '\n', { flag: 'wx', mode: 0o600 });
}

function key(root) {
  const stat = lstatSync(root, { bigint: true });
  need(stat.isDirectory() && stat.ino > 0n && stat.birthtimeNs > 0n && relative(realpathSync(root), root) === '', 'Expected an original directory identity');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function closedDatabase(path) {
  need(!['-wal', '-shm', '-journal'].some(ext => entry(path + ext)), 'Use a closed, private archived authority database');
  return readStable(path, 4 * 1024 * 1024).bytes;
}

export function loadLineageArchive(root) {
  const reportPath = join(root, 'report.json'), reportBytes = readStable(reportPath, 1024 * 1024).bytes;
  const report = JSON.parse(reportBytes), proof = deriveSquadSeedReplay(report), baseline = lineageBaseline(report), plan = planNativeSeed(report);
  const roots = { retired: join(root, 'cordon-worker'), independent: join(root, 'garbage-worker'), owner: join(root, 'owner-descendant', 'garbage-worker') };
  const roles = { retired: proof.byRole.retired, independent: proof.byRole.independent, owner: proof.byRole.receiver };
  need(relative(proof.source.root, roots.retired) === '' && relative(proof.destination.root, roots.owner) === '' &&
    ![roots.owner, roots.independent].some(path => entry(join(path, '.zonem-host.lock'))), 'Expected the recorded stopped archive directories');
  for (const [role, path] of Object.entries(roots)) {
    const boot = proof.boot[role === 'owner' ? 'receiver' : role];
    need(readStable(join(path, 'appdata', 'zonem', 'worker-level.txt'), 64).bytes.toString() === roles[role].level + '\n' &&
      readStable(join(path, 'appdata', 'zonem', 'worker-epoch.txt'), 64).bytes.toString() === boot + '\n', 'Archived worker marker changed');
  }
  const seal = readStable(join(roots.retired, '.zonem-host.lock'), 512).bytes.toString();
  need(seal === squadCheckpointSeal(proof.source), 'Archived Cordon retirement seal changed');
  const retiredPair = committedPair(roots.retired, roles.retired.level, proof.source.generation);
  const ownerPair = committedPair(roots.owner, roles.owner.level, baseline.origin);
  baseline.corpseAmmo = serializedCorpseAmmo(ownerPair.native, baseline);
  const originalDb = join(root, archiveDb), bytes = closedDatabase(originalDb);
  const guard = () => {
    need(closedDatabase(originalDb).equals(bytes) && readStable(reportPath, 1024 * 1024).bytes.equals(reportBytes) &&
      readStable(join(roots.retired, '.zonem-host.lock'), 512).bytes.toString() === seal, 'Original archive changed during trial');
    committedPair(roots.retired, roles.retired.level, retiredPair.generation);
    committedPair(roots.owner, roles.owner.level, ownerPair.generation);
  };
  return { proof, baseline, plan, roots, roles, seal, retiredPair, ownerPair, bytes, guard };
}

export function createLineageFork(archive, path, roots) {
  writeFileSync(path, archive.bytes, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(path);
  const { proof, baseline, roles } = archive;
  try {
    db.exec('BEGIN IMMEDIATE');
    const moves = db.prepare('SELECT * FROM squad_world_checkpoint_moves').all(), move = moves[0];
    const oldReservation = db.prepare('SELECT * FROM squad_world_checkpoint_targets').all();
    const current = db.prepare('SELECT * FROM squad_authority').all();
    const cohort = db.prepare('SELECT * FROM squad_world_checkpoint_squads').all();
    const deaths = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
    need(moves.length === 1 && oldReservation.length === 1 && current.length === 2 && cohort.length === 2 &&
      move.source_world === roles.retired.world && move.destination_world === roles.owner.world && move.destination_epoch === baseline.adoptedEpoch &&
      move.source_epoch === proof.source.epoch && move.source_stem === proof.source.generation.stem && move.source_native === proof.source.generation.native &&
      move.source_marshal === proof.source.generation.marshal && move.destination_stem === baseline.origin.stem &&
      move.destination_native === baseline.origin.native && move.destination_marshal === baseline.origin.marshal &&
      move.first_seq === proof.destination.first.sequence && move.last_seq === proof.destination.last.sequence &&
      isDeepStrictEqual({ ...oldReservation[0] }, { world: roles.owner.world, source_world: roles.retired.world, ...proof.source.generation }),
      'SQLite does not record the original sealed adoption and reservation');
    for (const { squad, revision, dead } of baseline.cohorts) {
      const row = current.find(item => item.id === squad.id), moved = cohort.find(item => item.squad_id === squad.id);
      const prior = proof.source.squads.find(item => item.squad.id === squad.id);
      need(row?.owner_level === baseline.adopted.level && row.owner_world === baseline.adopted.world && row.lease === null &&
        row.revision === revision && isDeepStrictEqual(JSON.parse(row.roster), squad) && moved?.source_world === roles.retired.world &&
        moved.roster === row.roster && moved.revision === revision && moved.evidence === prior.evidence &&
        isDeepStrictEqual(JSON.parse(moved.dead), dead) && isDeepStrictEqual(deaths.all(squad.id).map(item => item.member_id), dead),
        'Archived cohort, current ownership or casualty differs from proven adoption');
    }
    const bind = db.prepare('UPDATE squad_workers SET directory = ? WHERE directory = ? AND level = ? AND world = ?');
    for (const [role, worker] of Object.entries(roles))
      need(bind.run(key(roots[role]), key(archive.roots[role]), worker.level, worker.world).changes === 1, 'Archived SQLite directory binding differs');
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally { db.close(); }
  archive.guard();
}

export function retainRetirement(archive, root) {
  const { level } = archive.roles.retired;
  stagePair(root, level, archive.retiredPair);
  const io = join(root, 'appdata', 'zonem');
  mkdirSync(io);
  writeFileSync(join(root, '.zonem-host'), 'ZoneM host worker\n', { flag: 'wx' });
  writeFileSync(join(root, '.zonem-host.lock'), archive.seal, { flag: 'wx', flush: true });
  writeFileSync(join(io, 'worker-epoch.txt'), archive.proof.source.epoch + '\n', { flag: 'wx' });
  writeFileSync(join(io, 'worker-level.txt'), level + '\n', { flag: 'wx' });
}
