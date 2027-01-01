import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { openSquadAuthority, squadCheckpointSeal } from '../src/squad-authority.mjs';
import { adoptStoppedLineage, auditArchivedLineage, buildStoppedLineage } from '../harness/squad-lineage.mjs';
import { lineageControls, lineageObservation, renderLineageProbes } from '../harness/squad-lineage-observation.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage', darkscape = 'k01_darkscape';
const section = 'sim_default_stalker_0';
const tag = value => value.repeat(32);
const ep = value => value.repeat(29);
const hash = text => createHash('sha256').update(text).digest('hex');
const group = (id, label, map) => ({ tag: tag(label), squad: { id, name: `loner${id}`, section: 'stalker_sim_squad_novice', leaderId: id + 1, map },
  members: [1, 2, 3].map(offset => {
    const member = id + offset, item = id + offset + 5;
    return { id: member, name: `stock${member}`, section, online: false, items: [
      { id: item, name: `rifle${item}`, section: 'wpn_svt40', kind: 'weapon', parentId: member, online: false, condition: 0.8,
        serverCondition: 0.8, rounds: 7, serverRounds: 7 },
    ] };
  }) });
const primary = group(100, 'a', darkscape), auxiliary = group(200, 'e', 'l06_rostok');
const rosters = [{ id: primary.tag, commander: tag('b'), members: [tag('b'), tag('c'), tag('d')] },
  { id: auxiliary.tag, commander: tag('f'), members: [tag('f'), tag('1'), tag('2')] }];
const cohort = rosters.map((squad, i) => ({ squad, revision: i === 0 ? 3 : 2, dead: i === 0 ? [squad.commander] : [] }));

function nativeFrame(level, boot, sequence) {
  const active = level === darkscape ? 1 : 0;
  const header = `common-casualty-v1 ${primary.tag} ${boot} ${level} ${sequence} 100 2 102\n`;
  const casualty = primary.members.map(row => {
    const alive = row.id !== 101;
    return `${row.id} ${row.name} ${row.section} ${darkscape} ${alive ? 1 : 0} ${active} ${active} ${alive ? '100 102' : '65535 65535'}`;
  }).join('\n') + '\nEND\n';
  const trackedItems = primary.members.flatMap(row => row.items).map(row =>
    `${row.id} ${row.name} ${row.section} ${row.parentId} ${active} weapon 7 7 0.8 ${active ? '0.8' : '-'}`).join('\n') + '\nEND\n';
  function inventory(origin, members, leader, online) {
    const { squad } = origin;
    return [`squad-inventory-v1 ${origin.tag} ${sequence} restored ${level} ${boot}`,
      `s ${squad.id} ${squad.name} ${squad.section} ${leader} ${squad.map} ${members.length}`,
      ...members.flatMap(row => [`m ${row.id} ${row.name} ${row.section} ${online} 1`, ...row.items.map(item =>
        `i ${item.id} ${row.id} ${item.name} ${item.section} ${online} weapon 0.8 0.8 7 7`)]), 'END', ''].join('\n');
  }
  return { casualty: header + casualty, trackedItems: header + trackedItems, skewMs: 125,
    primaryInventory: inventory(primary, primary.members.slice(1), 102, active), auxiliaryInventory: inventory(auxiliary, auxiliary.members, 201, 0) };
}

function workspace(t, parent = tmpdir(), resources = []) {
  const root = realpathSync(parent), directory = mkdtempSync(join(root, 'zonem-squad-lineage-'));
  t.after(() => {
    for (const resource of resources.reverse()) resource.close();
    assert.equal(dirname(realpathSync(directory)), root);
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function data(level, label) {
  const native = `${label} stock ALife fixture`, marshal = `${label} stock Marshal fixture`;
  return { generation: { stem: `zonem_${level}_${hash(label).slice(0, 32)}`, native: hash(native), marshal: hash(marshal) }, native, marshal };
}

function stop(node, saved) {
  const app = join(node.root, 'appdata'), mail = join(app, 'zonem'), saves = join(app, 'zonem_saves');
  mkdirSync(mail, { recursive: true });
  mkdirSync(saves, { recursive: true });
  writeFileSync(join(mail, 'worker-level.txt'), node.worker.level + '\n');
  writeFileSync(join(mail, 'worker-epoch.txt'), node.epoch + '\n');
  const { generation, native, marshal } = saved;
  writeFileSync(join(saves, generation.stem + '.scop'), native);
  writeFileSync(join(saves, generation.stem + '.scoc'), marshal);
  writeFileSync(join(saves, `zonem-${node.worker.level}.json`), JSON.stringify({ version: 1, level: node.worker.level, stem: generation.stem,
    size: Buffer.byteLength(native), sha256: generation.native, companion: { size: Buffer.byteLength(marshal), sha256: generation.marshal } }));
  writeFileSync(join(node.root, '.zonem-host.lock'), squadCheckpointSeal(node), { flag: 'wx' });
}

async function stoppedFixture(t) {
  const resources = [];
  const root = workspace(t, tmpdir(), resources), path = join(root, 'authority.sqlite');
  const authority = openSquadAuthority(path), db = new DatabaseSync(path);
  resources.push(authority, db);
  function provision(name) {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, '.zonem-host'), 'ZoneM host worker\n');
    return dir;
  }
  const seedRoot = provision('cordon'), firstRoot = provision('garbage'), lastRoot = provision('darkscape');
  const predecessor = authority.worker(cordon, seedRoot);
  for (const squad of rosters) authority.register(squad, predecessor);
  authority.observeRoster(primary.tag, predecessor, cohort[0].dead);
  const original = data(cordon, 'initial'), adoptedSave = data(garbage, 'adopted'), stage = data(darkscape, 'second');
  const firstSource = { state: 'retired', worker: predecessor, root: seedRoot, epoch: ep('1'), generation: original.generation,
    squads: cohort.map(({ revision, ...row }, i) => ({ ...row, revision: revision - 1, evidence: hash(`test first adoption ${i}`) })) };
  stop(firstSource, original);
  const adopted = authority.reserveCheckpointDestination({ source: firstSource, level: garbage, root: firstRoot });
  const firstEpoch = ep('2');
  const priorFrame = sequence => ({ epoch: firstEpoch, sequence, squads: firstSource.squads.map(({ squad, dead, evidence }) => ({ squad, dead, evidence })) });
  const firstDestination = { state: 'verified-cold', worker: adopted, root: firstRoot, epoch: firstEpoch, generation: adoptedSave.generation,
    origin: original.generation, first: priorFrame(1), last: priorFrame(2) };
  stop(firstDestination, adoptedSave);
  assert.equal(await authority.adoptWorldCheckpoint({ source: firstSource, destination: firstDestination }), true);

  const oldSeal = join(firstRoot, '.zonem-host.lock');
  assert.equal(readFileSync(oldSeal, 'utf8'), squadCheckpointSeal(firstDestination));
  unlinkSync(oldSeal); // Test-only simulation of the coordinator releasing its verified-cold seal.
  const baseline = { primary, auxiliary, deadId: 101, successor: 102, predecessor, adopted, adoptedEpoch: firstEpoch, origin: adoptedSave.generation, cohorts: cohort };
  const from = { state: 'retired', worker: adopted, root: firstRoot, epoch: ep('3'), generation: adoptedSave.generation,
    observations: { generation: adoptedSave.generation, frames: [nativeFrame(garbage, ep('3'), 1), nativeFrame(garbage, ep('3'), 2)] } };
  stop(from, adoptedSave);
  const worker = authority.reserveCheckpointDestination({ source: from, level: darkscape, root: lastRoot });
  assert.ok(worker);
  const to = { state: 'verified-cold', worker, root: lastRoot, epoch: ep('4'), generation: stage.generation, origin: adoptedSave.generation,
    observations: { generation: stage.generation, frames: [nativeFrame(darkscape, ep('4'), 7), nativeFrame(darkscape, ep('4'), 8)] } };
  stop(to, stage);
  return { db, authority, baseline, source: from, destination: to, path, databasePath: path, originalSeal: join(seedRoot, '.zonem-host.lock') };
}

test('compiled restore-only probes retain checked live-object and watched-inventory observations', async () => {
  const lua = await Lua.create();
  try {
    for (const level of [garbage, darkscape]) {
      const probes = renderLineageProbes(level);
      for (const source of Object.values(probes)) {
        lua.ctx.source = source;
        await lua.doString('assert(loadstring(source))');
      }
      assert.match(probes.primary, /request\.mode ~= 'restored'/);
      assert.match(probes.auxiliary, /squad-cohort-inventory-out/);
      assert.match(probes.casualty, /live:death_time\(\)/);
    }
    const control = lineageControls({ primary, auxiliary });
    assert.equal(control['squad-casualty-watch.txt'], `${primary.tag} 100 101 102 103\n`);
    assert.equal(control['squad-reconcile-items.txt'], '106\n107\n108\n');
  } finally { lua.global.close(); }
});

test('canonical evidence checks activation before comparing durable native loot and casualty identity', () => {
  const baseline = { primary, auxiliary, deadId: 101, successor: 102 };
  const old = nativeFrame(garbage, ep('3'), 1), loaded = nativeFrame(darkscape, ep('4'), 7);
  const measure = raw => lineageObservation(raw, baseline, { level: darkscape, epoch: ep('4') });
  assert.equal(lineageObservation(old, baseline, { level: garbage, epoch: ep('3') }).primary, measure(loaded).primary);
  assert.equal(lineageObservation(old, baseline, { level: garbage, epoch: ep('3') }).auxiliary, measure(loaded).auxiliary);
  assert.throws(() => measure({ ...loaded, casualty: loaded.casualty.replace('0 1 1 65535', '0 0 0 65535') }), /activation/);
  assert.throws(() => measure({ ...loaded, trackedItems: loaded.trackedItems.replace('0.8 0.8', '0.8 0.9') }), /condition/);
  assert.throws(() => measure({ ...loaded, trackedItems: loaded.trackedItems.replace('101 1 weapon', '102 1 weapon') }), /ownership/);
  assert.throws(() => measure({ ...loaded, auxiliaryInventory: loaded.auxiliaryInventory.replace(' 7 7', ' 6 6') }), /Intact cohort/);
});

test('a sealed corpse box requires matching identity and live round count', () => {
  const box = { id: 110, parentId: 101, name: 'ammo_9x18110', section: 'ammo_9x18', kind: 'box', rounds: 6 };
  const baseline = { primary, auxiliary, deadId: 101, successor: 102, corpseAmmo: [box] };
  function observe(level, row) {
    const boot = ep('3'), raw = nativeFrame(level, boot, 1);
    raw.trackedItems = raw.trackedItems.replace('END\n', row + '\nEND\n');
    return lineageObservation(raw, baseline, { level, epoch: boot });
  }
  const offline = '110 ammo_9x18110 ammo_9x18 101 0 box - - 1 -';
  const online = '110 ammo_9x18110 ammo_9x18 101 1 box 6 - 1 1';
  assert.equal(observe(garbage, offline).primary, observe(darkscape, online).primary);
  assert.throws(() => observe(darkscape, online.replace('box 6', 'box 5')), /corpse ammo/);
  assert.throws(() => observe(darkscape, online.replace(' 101 ', ' 102 ')), /corpse ammo/);
  assert.throws(() => observe(garbage, '110 absent'), /corpse ammo/);
});

test('the real authority commits a second fixture handoff, preserving both older seals and cohort revisions', async t => {
  const fixture = await stoppedFixture(t);
  const { source, destination, baseline, path, authority, db, originalSeal } = fixture;
  const complete = buildStoppedLineage(fixture);
  assert.deepEqual(complete.source.squads.map(row => row.revision), [3, 2]);
  assert.equal(authority.revision(primary.tag, destination.worker), undefined);
  assert.equal(await adoptStoppedLineage(fixture), true);
  const reopened = openSquadAuthority(path);
  try {
    assert.deepEqual(cohort.map(row => reopened.revision(row.squad.id, destination.worker)), [4, 3]);
    assert.deepEqual([...reopened.observeRoster(primary.tag, destination.worker, []).dead], cohort[0].dead);
    for (const old of [baseline.predecessor, source.worker])
      assert.ok(cohort.every(row => reopened.revision(row.squad.id, old) === undefined));
    assert.equal(db.prepare('SELECT count(*) AS count FROM squad_world_checkpoint_moves').get().count, 2);
    assert.ok(existsSync(originalSeal));
    assert.equal(readFileSync(join(source.root, '.zonem-host.lock'), 'utf8'), squadCheckpointSeal(source));
    assert.equal(readFileSync(join(destination.root, '.zonem-host.lock'), 'utf8'), squadCheckpointSeal(destination));
  } finally { reopened.close(); }
});

test('missing raw evidence or either stopped seal keeps the first adopted owner', async t => {
  const fixture = await stoppedFixture(t);
  const { source, destination, db, authority } = fixture;
  const drift = structuredClone(destination);
  drift.observations.frames[1].trackedItems = '';
  assert.throws(() => buildStoppedLineage({ ...fixture, destination: drift }), /Watched item/);
  const other = structuredClone(destination);
  other.observations.frames[1] = other.observations.frames[0];
  assert.throws(() => buildStoppedLineage({ ...fixture, destination: other }), /did not advance/);
  const seal = join(destination.root, '.zonem-host.lock');
  unlinkSync(seal);
  assert.equal(await adoptStoppedLineage(fixture), false);
  writeFileSync(seal, squadCheckpointSeal(destination), { flag: 'wx' });
  unlinkSync(join(source.root, '.zonem-host.lock'));
  assert.equal(await adoptStoppedLineage(fixture), false);
  assert.equal(db.prepare('SELECT count(*) AS count FROM squad_world_checkpoint_moves').get().count, 1);
  assert.deepEqual(cohort.map(row => authority.revision(row.squad.id, source.worker)), [3, 2]);
});

test('real capture audit finds the precise native and custody gaps without asserting a transfer', {
  skip: !['.local/cohort330/report.json', '.local/seed376/report.json'].every(existsSync),
}, t => {
  const directory = workspace(t, '.local');
  const report = auditArchivedLineage({ cohort: '.local/cohort330', native: '.local/seed376', work: join(directory, 'audit') });
  assert.equal(report.outcome, 'archive-not-adoptable');
  assert.equal(report.darkscapeReservations, 0);
  assert.deepEqual(report.captureSequences, [10, 11]);
  assert.deepEqual(report.revisions, [3, 2]);
  assert.equal(report.blockers.length, 3);
});
