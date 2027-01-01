import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { openStoryWorld } from '../src/migration.mjs';
import { createPopulation } from '../src/population.mjs';
import { squadCheckpointSeal } from '../src/squad-authority.mjs';
import { compareCohortInventory, compareCommonInventory, parseCommonCasualtyFrame, parseCommonInventoryFrame, sameGeneration } from './squad-common-root.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const database = 'casualty-authority.sqlite';
const paths = { retired: 'cordon-worker', independent: 'garbage-worker', receiver: join('owner-descendant', 'garbage-worker') };
const cordon = 'l01_escape', garbage = 'l02_garbage';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => hash(JSON.stringify(value));
const assert = (condition, message) => { if (!condition) throw Error(message); };
const tag = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const epoch = value => typeof value === 'string' && /^[0-9]{29}$/.test(value);
const isWorker = (worker, level) => worker?.level === level && tag(worker.world);
const sameWorker = (a, b) => a?.level === b?.level && a?.world === b?.world;
const sorted = values => [...values].sort();
const generation = record => ({ stem: record.stem, native: record.sha256, marshal: record.companion?.sha256 });

function sameSquad(a, b) {
  return a?.id === b.id && a.commander === b.commander && Array.isArray(a.members) && isDeepStrictEqual(sorted(a.members), sorted(b.members));
}

function catalogueGroup(original, source) {
  assert(tag(original?.tag) && Array.isArray(original.members) && original.members.length === 3 && original.squad?.map !== original.actorLevel &&
    original.members.every(row => Number.isInteger(row.id) && row.id > 0 && row.id < 65535 && /^sim_default_[\w.-]+$/.test(row.section) &&
      typeof row.name === 'string' && row.name && row.online === false), 'Missing original offline squad roster');
  const roster = original.members.map(({ id, name, section }) => ({ engineId: id, section,
    member: digest([original.tag, original.squad.id, id, name, section]).slice(0, 32) }));
  const squad = { id: original.tag, commander: roster.find(row => row.engineId === original.squad.leaderId)?.member,
    members: roster.map(row => row.member) };
  assert(tag(squad.commander) && sameSquad(source?.squad, squad), 'Original native roster does not match checkpoint tags');
  return { group: original.tag, roster, squad };
}

function verifyPrimary(frame, original, deadId, workerEpoch, level) {
  assert(frame?.epoch === workerEpoch && frame.actorLevel === level && frame.count === (deadId === undefined ? 3 : 2) &&
    frame.members?.length === 3 && frame.members.some(row => row.id === frame.commander && row.alive), 'Native primary sample is incomplete');
  for (const row of original.members) {
    const seen = frame.members.find(member => member.id === row.id);
    const alive = row.id !== deadId;
    assert(seen?.name === row.name && seen.section === row.section && seen.map === original.squad.map && seen.alive === alive &&
      seen.online === false && seen.live === false && seen.group === (alive ? original.squad.id : 65535) &&
      seen.commander === (alive ? frame.commander : 65535), 'Native primary identity, life or group changed');
  }
}

export function deriveSquadSeedReplay(report) {
  const rec = report?.reconciliation, lineage = rec?.lineage, batch = lineage?.batch;
  const source = batch?.source, destination = batch?.destination;
  const clone = rec?.clone, primary = report?.original, auxiliary = report?.cohort?.original;
  assert(report?.outcome === 'passed' && rec?.outcome === 'passed' && report.casualty?.outcome === 'passed' &&
    rec.handoff?.status === 'adopted-fresh-cohort' && source?.state === 'retired' && destination?.state === 'verified-cold' &&
    isWorker(source.worker, cordon) && isWorker(clone, garbage) && isWorker(destination.worker, garbage) &&
    new Set([source.worker.world, clone.world, destination.worker.world]).size === 3 &&
    sameWorker(source.worker, rec.owner) && sameWorker(source.worker, rec.handoff.source) &&
    sameWorker(destination.worker, rec.handoff.destination) && sameWorker(destination.worker, rec.authority?.owner) &&
    rec.authority.cloneAuthorized === false && lineage.control?.retainedWorld === clone.world, 'Expected a completed two-squad authority handoff');

  const byRole = { retired: source.worker, independent: clone, receiver: destination.worker };
  const boot = { retired: source.epoch, independent: report.workers?.garbage?.epoch, receiver: lineage.restartedEpoch };
  assert([...Object.values(boot), destination.epoch].every(epoch) && new Set([...Object.values(boot), destination.epoch]).size === 4 &&
    report.workers?.cordon?.epoch === boot.retired && primary?.tag === report.tag && auxiliary?.tag === report.cohort.tag &&
    auxiliary.epoch === primary.epoch && auxiliary.actorLevel === cordon && primary.actorLevel === cordon &&
    [primary.squad.map, auxiliary.squad.map].every(map => map !== cordon && map !== garbage) &&
    primary.squad.map !== auxiliary.squad.map && source.squads?.length === 2 && rec.authority.squads?.length === 2,
    'Missing separate boot epochs and original two-map cohort');

  const cohorts = [catalogueGroup(primary, source.squads[0]), catalogueGroup(auxiliary, source.squads[1])];
  assert(sameSquad(report.cohort.roster, cohorts[1].squad) && new Set(cohorts.flatMap(row => row.roster.map(member => member.engineId))).size === 6,
    'Cohort catalogue is incomplete or overlaps native slots');
  const deadId = report.casualty.nativeVictim;
  assert(deadId === primary.squad.leaderId && cohorts[0].roster.every(row => report.casualty.memberTags?.[row.engineId] === row.member) &&
    isDeepStrictEqual(source.squads[0].dead, [cohorts[0].squad.commander]) && source.squads[1].dead.length === 0 &&
    source.squads[0].revision === 2 && source.squads[1].revision === 1, 'Missing original witnessed casualty');
  verifyPrimary(report.casualty.afterClone, primary, undefined, boot.independent, garbage);
  assert(report.pairs?.length === 2 && report.pairs.every(row => row.receiptSkewMs >= 0 && row.receiptSkewMs <= 3000 &&
    row.cordon?.epoch === boot.retired && row.garbage?.epoch === boot.independent &&
    compareCommonInventory(primary, row.cordon).match && compareCommonInventory(primary, row.garbage).match) &&
    report.pairs[0].cordon.sequence < report.pairs[1].cordon.sequence && report.pairs[0].garbage.sequence < report.pairs[1].garbage.sequence &&
    ['originalBranch', 'independentBranch'].every(name => report.cohort.comparisons?.[name]?.comparison?.match === true),
    'Missing convergent common-root branch samples');

  const stages = [['sealedOwner', boot.retired, cordon], ['cold', destination.epoch, garbage],
    ['advancing', destination.epoch, garbage], ['adoptedCold', boot.receiver, garbage], ['adoptedAdvancing', boot.receiver, garbage]];
  const measured = stages.map(([phase, workerEpoch, level]) => {
    const observed = lineage[phase], secondary = lineage.cohort?.[phase];
    verifyPrimary(observed?.frame, primary, deadId, workerEpoch, level);
    assert(secondary?.auxiliary?.epoch === workerEpoch && secondary.auxiliary.actorLevel === level &&
      secondary.primarySequence === observed.frame.sequence && secondary.skewMs >= 0 && secondary.skewMs <= 3000 &&
      compareCohortInventory(auxiliary, secondary.auxiliary).match, `Missing overlapping cohort observation ${phase}`);
    const { frame, items, inventory } = observed;
    const evidence = [digest([frame.commander, frame.members, items, inventory.squad, inventory.members]),
      digest([secondary.auxiliary.squad, secondary.auxiliary.members, secondary.auxiliary.runtimeBolts])];
    assert(evidence.every((value, i) => value === source.squads[i].evidence), `Native cohort digest mismatch at ${phase}`);
    return { sequence: frame.sequence, auxiliary: secondary.auxiliary.sequence };
  });
  assert(measured[1].sequence < measured[2].sequence && measured[3].sequence < measured[4].sequence &&
    measured[1].auxiliary < measured[2].auxiliary && measured[3].auxiliary < measured[4].auxiliary, 'Cohort sequences did not advance');
  for (const [receipt, index] of [[destination.first, 1], [destination.last, 2]]) {
    assert(receipt?.epoch === destination.epoch && receipt.sequence === measured[index].sequence && receipt.squads?.length === 2 &&
      receipt.squads.every((row, i) => sameSquad(row.squad, cohorts[i].squad) && row.evidence === source.squads[i].evidence &&
        isDeepStrictEqual(row.dead, source.squads[i].dead)), 'Cold adoption receipt disagrees with native cohort evidence');
  }
  assert(rec.authority.squads.every((row, i) => row.id === cohorts[i].group && row.revision === source.squads[i].revision + 1 &&
    row.staleOwnerDenied && row.independentCloneDenied && isDeepStrictEqual(row.dead, source.squads[i].dead)), 'Missing final recorded authority verdicts');
  const currentCommander = lineage.adoptedAdvancing.frame.commander;
  return { byRole, boot, source, destination, deadId, currentCommander,
    seed: { branches: Object.values(byRole), cohorts: cohorts.map(({ group, roster }) => ({ group, roster })) }, cohorts };
}

function bounded(path, maximum) {
  const before = lstatSync(path);
  assert(before.isFile() && before.size > 0 && before.size <= maximum && resolvedSame(realpathSync(path), path),
    'Expected a bounded regular replay artifact in the archive');
  const bytes = readFileSync(path);
  const after = lstatSync(path);
  assert(bytes.length === before.size && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ino === after.ino,
    'Replay artifact changed while reading');
  return bytes;
}

function closedDatabase(root) {
  const path = join(root, database);
  assert(lstatSync(path).nlink === 1, 'Replay requires a private archived database file');
  for (const suffix of ['-wal', '-shm', '-journal'])
    assert(!lstatSync(path + suffix, { throwIfNoEntry: false }), 'Replay requires a stopped checkpoint database without sidecars');
  return path;
}

function directoryKey(root) {
  const stat = lstatSync(root, { bigint: true });
  assert(stat.isDirectory() && stat.ino > 0n && stat.birthtimeNs > 0n, 'Replay requires a stable ordinary worker directory');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function savePair(root, level, manifest) {
  assert(manifest?.version === 1 && manifest.level === level && typeof manifest.stem === 'string' &&
    manifest.stem.startsWith(`zonem_${level}_`) && tag(manifest.stem.slice(`zonem_${level}_`.length)), 'Invalid archived save manifest');
  for (const [suffix, item] of [['.scop', manifest], ['.scoc', manifest.companion]]) {
    const bytes = bounded(join(root, 'appdata', 'zonem_saves', manifest.stem + suffix), 16 * 1024 * 1024);
    assert(bytes.length === item?.size && hash(bytes) === item.sha256, 'Archived native or Marshal fingerprint differs');
  }
}

function legacyRows(directory, level, roster) {
  const text = bounded(join(directory, 'appdata', 'zonem', 'population-out.txt'), 2 * 1024 * 1024).toString('ascii');
  const population = createPopulation(level);
  assert(population.ingest(text, 1), 'Archived population mailbox is not a complete legacy frame');
  const candidates = text.slice(0, -5).split('\n').slice(1).map(line => line.split(/\s+/));
  const slots = new Set(roster.map(row => String(row.engineId)));
  const known = row => slots.has(/^e(\d+)_/.exec(row[1])?.[1]);
  const control = candidates.find(row => !known(row) && row[7] === 's' && Number(row[6]) > 0 &&
    row[8].startsWith('sim_default_') && !row.some(field => field.startsWith('story=')));
  assert(control, 'Archived population lacks an unrelated ordinary control');
  return { control, rows: candidates.length, trackedRows: candidates.filter(known).length, format: 'legacy' };
}

function resolvedSame(a, b) { return typeof a === 'string' && isAbsolute(a) && relative(a, b) === ''; }

function archive(source, report, proof) {
  const { byRole, boot, source: old, destination: adopted, seed } = proof;
  const lineage = report.reconciliation.lineage;
  const original = report.original, auxiliary = report.cohort.original;
  const directories = Object.fromEntries(Object.entries(paths).map(([role, path]) => [role, join(source, path)]));
  assert(resolvedSame(old.root, directories.retired) && resolvedSame(adopted.root, directories.receiver) &&
    isDeepStrictEqual(adopted.origin, old.generation) && isDeepStrictEqual(generation(lineage.sealed), old.generation) &&
    isDeepStrictEqual(generation(lineage.staged), adopted.generation), 'Adopted generations do not bind the archived roles');
  const common = report.commonCheckpoint?.manifest;
  assert(report.commonCheckpoint?.copies?.length === 2 && [directories.retired, join(source, 'worker')].every(directory =>
    report.commonCheckpoint.copies.some(copy => resolvedSame(copy.directory, directory) && copy.level === cordon && copy.stem === common?.stem)) &&
    lineage.control.original === report.garbageCheckpoint?.stem && common?.stem !== old.generation.stem &&
    report.garbageCheckpoint.sha256 !== adopted.generation.native, 'Missing original fork provenance');

  const mail = Object.fromEntries(Object.entries(directories).map(([role, directory]) => {
    const level = byRole[role].level, app = join(directory, 'appdata', 'zonem');
    assert(resolvedSame(realpathSync(directory), directory) && bounded(join(app, 'worker-level.txt'), 60).toString() === level + '\n' &&
      bounded(join(app, 'worker-epoch.txt'), 60).toString() === boot[role] + '\n', 'Archive worker boot markers differ');
    const lock = join(directory, '.zonem-host.lock');
    assert(role === 'retired' ? bounded(lock, 512).toString() === squadCheckpointSeal(old) : !lstatSync(lock, { throwIfNoEntry: false }),
      'Expected the retired seal and two stopped workers');
    const scope = { epoch: boot[role], actorLevel: level };
    const primary = parseCommonCasualtyFrame(bounded(join(app, 'squad-casualty-sample.txt'), 4096).toString('ascii'), { ...scope, original });
    const secondary = parseCommonInventoryFrame(bounded(join(app, 'squad-cohort-inventory-out.txt'), 64 * 1024).toString('ascii'),
      { ...scope, tag: auxiliary.tag });
    verifyPrimary(primary, original, role === 'independent' ? undefined : proof.deadId, boot[role], level);
    assert(secondary && compareCohortInventory(auxiliary, secondary).match, 'Archived auxiliary mailbox disagrees with the original cohort');
    return [role, { ...legacyRows(directory, level, seed.cohorts.flatMap(row => row.roster)),
      primarySequence: primary.sequence, auxiliarySequence: secondary.sequence }];
  }));

  savePair(join(source, 'seed'), cordon, common);
  savePair(directories.retired, cordon, common);
  savePair(join(source, 'worker'), cordon, common);
  savePair(directories.independent, garbage, report.garbageCheckpoint);
  for (const [role, manifest] of [['retired', lineage.sealed], ['receiver', lineage.staged]]) {
    const level = byRole[role].level, directory = directories[role];
    const current = JSON.parse(bounded(join(directory, 'appdata', 'zonem_saves', `zonem-${level}.json`), 64 * 1024));
    assert(sameGeneration(current, manifest), 'Archived checkpoint is no longer the verified generation');
    savePair(directory, level, current);
  }
  return { directories, mail };
}

function rebind(db, evidence, sourceDirectories, replayDirectories) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { source, destination, byRole, cohorts } = evidence;
    const from = source.generation, to = destination.generation;
    assert(db.prepare('PRAGMA quick_check').get().quick_check === 'ok' &&
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='squad_seed_fence'").get(), 'Expected an intact pre-seed native authority database');
    const move = db.prepare('SELECT * FROM squad_world_checkpoint_moves').all();
    const expected = { source_world: source.worker.world, destination_world: destination.worker.world,
      source_epoch: source.epoch, destination_epoch: destination.epoch, source_stem: from.stem, source_native: from.native, source_marshal: from.marshal,
      destination_stem: to.stem, destination_native: to.native, destination_marshal: to.marshal,
      first_seq: destination.first.sequence, last_seq: destination.last.sequence };
    const reservation = db.prepare('SELECT * FROM squad_world_checkpoint_targets').all();
    assert(move.length === 1 && isDeepStrictEqual({ ...move[0] }, expected) && reservation.length === 1 &&
      isDeepStrictEqual({ ...reservation[0] }, { world: destination.worker.world, source_world: source.worker.world, ...from }),
      'SQLite checkpoint lineage does not match the archived adoption');
    const registrations = db.prepare('SELECT * FROM squad_authority').all();
    const moved = db.prepare('SELECT * FROM squad_world_checkpoint_squads').all();
    const members = db.prepare('SELECT member_id FROM squad_authority_members WHERE squad_id = ? ORDER BY member_id');
    const deaths = db.prepare('SELECT member_id FROM squad_deaths WHERE squad_id = ? ORDER BY member_id');
    assert(registrations.length === 2 && moved.length === 2, 'Expected exactly the adopted two-squad cohort in SQLite');
    for (const [i, { squad }] of cohorts.entries()) {
      const saved = source.squads[i], row = registrations.find(item => item.id === squad.id), transfer = moved.find(item => item.squad_id === squad.id);
      assert(row?.owner_world === destination.worker.world && row.owner_level === destination.worker.level && row.lease === null &&
        row.revision === saved.revision + 1 && sameSquad(JSON.parse(row.roster), squad) && transfer?.source_world === source.worker.world &&
        transfer.revision === row.revision && transfer.evidence === saved.evidence && transfer.roster === row.roster &&
        isDeepStrictEqual(JSON.parse(transfer.dead), sorted(saved.dead)) &&
        isDeepStrictEqual(deaths.all(squad.id).map(item => item.member_id), sorted(saved.dead)) &&
        isDeepStrictEqual(members.all(squad.id).map(item => item.member_id), sorted(squad.members)), 'SQLite roster, death or current owner differs');
    }
    const update = db.prepare('UPDATE squad_workers SET directory = ? WHERE directory = ? AND world = ? AND level = ?');
    for (const [role, { world, level }] of Object.entries(byRole))
      assert(update.run(directoryKey(replayDirectories[role]), directoryKey(sourceDirectories[role]), world, level).changes === 1,
        'Archived worker directory did not match its recorded SQLite binding');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function renderSeedReplayFrame({ cohorts, currentCommander, deadId }, control, { role, mode, boot, prefix }) {
  const seenDead = role === 'independent' ? undefined : deadId;
  const rows = [], tracked = [];
  const x = Number(control[2]), y = Number(control[3]), z = Number(control[4]);
  for (const [index, { group, roster, squad }] of cohorts.entries()) {
    const alias = mode === 'alias';
    const makeTag = member => alias ? `${prefix}${String(index * 10 + member).padStart(8, '0')}` : roster[member - 1].member;
    const groupTag = alias ? makeTag(0) : group;
    const commander = (index === 0 && seenDead !== undefined) ? roster.findIndex(row => row.engineId === currentCommander) :
      roster.findIndex(row => row.member === squad.commander);
    assert(commander >= 0, 'Missing replay commander binding');
    const survivors = sorted(roster.flatMap(({ engineId }, i) => engineId === seenDead ? [] : [makeTag(i + 1)])).join(',');
    for (const [i, { engineId, section }] of roster.entries()) {
      const id = `e${engineId}_${boot}${'0'.repeat(24)}`, dead = engineId === seenDead;
      tracked.push(id);
      const suffix = mode === 'missing' ? '-' : `${groupTag}:${makeTag(i + 1)}:${dead ? 'dead' : `${makeTag(commander + 1)}:${survivors}`}`;
      rows.push(`n ${id} ${x + tracked.length} ${y} ${z} 0 ${dead ? 0 : 1} s ${section} actors/replay - squad=${suffix}`);
    }
  }
  const ordinary = [...control];
  ordinary[10] = tracked[0];
  return { text: `1 squad-v1 ${boot}\n${[...rows, `${ordinary.join(' ')} squad=-`].join('\n')}\nEND\n`,
    tracked, controlId: control[1], pose: { x, y, z } };
}

function presentation(world, proof, replay, mail, { role, mode }, number, expected) {
  const boot = String(number).padStart(29, '0'), prefix = hash(`seed-replay-${number}`).slice(0, 24);
  const { level, world: owner } = proof.byRole[role];
  const { squadBinding } = world.forWorker(level, replay[role], boot, mode === 'alias' ? prefix : undefined);
  const { registry } = squadBinding, handle = registry.attach(level);
  try {
    assert(handle.world === owner, 'Replay accidentally minted a worker identity');
    const population = createPopulation(level, { project: rows => registry.project(handle, rows), isCurrent: row => registry.isCurrent(handle, row) });
    const { text, tracked, controlId, pose } = renderSeedReplayFrame(proof, mail[role].control, { role, mode, boot, prefix });
    assert(squadBinding.ingest(population, text, 1), 'Constructed replay frame was rejected by the parser');
    const control = population.get(controlId, 1), published = tracked.map(id => population.get(id, 1)).filter(Boolean);
    const view = population.view({ ...pose, level }, 1);
    assert(control && published.length === expected && view.length === expected + 1 &&
      control.target === (expected ? tracked[0] : '-') && view.every(row => row.storyKey === undefined && row.migrationRevision === undefined),
      `Unexpected publication for ${role}/${mode}`);
    const corpses = published.filter(row => row.hp === 0).length;
    assert(corpses === (expected && role !== 'independent' ? 1 : 0), 'Constructed corpse did not publish with the expected owner');
    return { role, mode, trackedPublished: expected, ordinaryPublished: 1, corpses };
  } finally { registry.detach(handle); }
}

function phase(path, proof, replay, mail, stage) {
  const world = openStoryWorld(path, { squadTracking: true, ...(stage === 1 && { squadSeed: proof.seed }) });
  const cases = stage === 0 ? [['independent', 'missing', 6]] : [
    ['retired', 'canonical', 0], ['retired', 'missing', 0], ['independent', 'canonical', 0], ['independent', 'missing', 0],
    ['independent', 'alias', 0], ['receiver', 'missing', 0], ['receiver', 'canonical', 6],
  ];
  try { return cases.map(([role, mode, expected], i) => presentation(world, proof, replay, mail, { role, mode }, stage * 10 + i + 1, expected)); }
  finally { world.close(); }
}

function within(root, target) {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

export function runSquadSeedReplay({ source = join(local, 'cohort330'), work }) {
  const root = realpathSync(local), requested = resolve(work), target = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  source = realpathSync(source);
  assert(within(root, source) && within(root, target) && !resolvedSame(source, target) && !within(source, target) && !within(target, source),
    'Use separate archived and fresh directories under the workspace .local directory');
  const reportPath = join(source, 'report.json'), reportBytes = bounded(reportPath, 1024 * 1024);
  const snapshot = bounded(closedDatabase(source), 4 * 1024 * 1024);
  const report = JSON.parse(reportBytes), proof = deriveSquadSeedReplay(report);
  const { directories, mail } = archive(source, report, proof);
  assert(hash(bounded(closedDatabase(source), 4 * 1024 * 1024)) === hash(snapshot), 'Archived authority database changed during evidence verification');
  mkdirSync(target);
  const cloned = join(target, database);
  writeFileSync(cloned, snapshot, { flag: 'wx', mode: 0o600 });
  const replay = Object.fromEntries(Object.keys(paths).map(role => [role, join(target, role)]));
  for (const directory of Object.values(replay)) mkdirSync(directory);
  const db = new DatabaseSync(cloned);
  try { rebind(db, proof, directories, replay); } finally { db.close(); }
  const beforeInstall = phase(cloned, proof, replay, mail, 0);
  const installed = phase(cloned, proof, replay, mail, 1);
  const reopened = phase(cloned, proof, replay, mail, 2);
  assert(isDeepStrictEqual(installed, reopened), 'Publication decisions changed on database reopen');
  const verifier = new DatabaseSync(cloned, { readOnly: true });
  try {
    assert(verifier.prepare('SELECT count(*) AS count FROM squad_workers').get().count === 3 &&
      isDeepStrictEqual(verifier.prepare('SELECT revision FROM squad_authority ORDER BY revision').all().map(row => row.revision), [2, 3]) &&
      verifier.prepare('SELECT count(*) AS count FROM squad_deaths').get().count === 1 &&
      verifier.prepare('SELECT count(*) AS count FROM squad_seed_fence').get().count === 1, 'Replay changed the native authority cohort');
  } finally { verifier.close(); }
  assert(hash(bounded(closedDatabase(source), 4 * 1024 * 1024)) === hash(snapshot) && hash(bounded(reportPath, 1024 * 1024)) === hash(reportBytes),
    'Original archived report or database changed during replay');
  const result = { outcome: 'constructed-publication-replay-passed', sourceReportSha256: hash(reportBytes), sourceDatabaseSha256: hash(snapshot),
    verifiedSavePairs: 6, catalogue: proof.seed, populationEvidence: Object.fromEntries(Object.entries(mail).map(([role, { rows, trackedRows, format }]) =>
      [role, { rows, trackedRows, format }])), nativeObserverEvidence: Object.fromEntries(Object.entries(mail).map(([role, { primarySequence, auxiliarySequence }]) =>
      [role, { primarySequence, auxiliarySequence }])), beforeInstall, installed, reopened, nativeTrackedPublicationVerified: false };
  writeFileSync(join(target, 'report.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { source: { type: 'string' }, work: { type: 'string' } } });
    assert(values.work, 'Use --work NEW_LOCAL_DIRECTORY and optionally --source CLOSED_COHORT_DIRECTORY');
    const result = runSquadSeedReplay(values);
    console.log(`${result.outcome}. Report: ${join(resolve(values.work), 'report.json')}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
