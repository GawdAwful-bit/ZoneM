import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { runSquadReconciliation } from '../harness/squad-reconcile.mjs';

const key = (char) => char.repeat(32);
const source = { level: 'l01_escape', world: key('1') };
const destination = { level: 'l02_garbage', world: key('2') };
const commander = key('b');
const squad = { id: key('a'), commander, members: [key('c'), commander, key('d')] };
const checkpoint = 'e'.repeat(64);

test('a cold descendant must carry both owner files and exactly the registered casualty', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-squad-lineage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openSquadAuthority(join(root, 'squads.sqlite'));
  const other = openSquadAuthority(join(root, 'squads.sqlite'));
  try {
    const worker = (level, name) => {
      const dir = join(root, name);
      mkdirSync(dir);
      return db.worker(level, dir);
    };
    const a = worker(source.level, 'retiring'), b = worker(destination.level, 'receiver');
    const c = worker(destination.level, 'contender');
    db.register(squad, a);
    db.observeRoster(squad.id, a, [commander]);
    const retired = { state: 'retired', worker: a, squad, dead: [commander], native: '1'.repeat(64),
      marshal: '2'.repeat(64), evidence: '3'.repeat(64) };
    const fresh = { state: 'verified-cold', worker: b, squad, dead: [commander], native: '4'.repeat(64),
      marshal: '5'.repeat(64), evidence: retired.evidence, originNative: retired.native, originMarshal: retired.marshal,
      first: 1, last: 2 };
    const adopt = (destination, expectedRevision = 2) =>
      db.adoptCheckpoint(squad.id, { source: retired, destination, expectedRevision });
    for (const change of [{ originNative: checkpoint }, { originMarshal: checkpoint }, { dead: [] },
      { dead: [key('c')] }, { evidence: checkpoint }, { state: 'loading' }, { last: 1 },
      { native: retired.native }, { worker: destination }, { squad: { ...squad, commander: key('c') } }]) {
      assert.equal(adopt({ ...fresh, ...change }), false);
      assert.equal(other.revision(squad.id, a), 2);
    }
    assert.equal(adopt(fresh, 3), false);
    assert.equal(adopt(fresh), true);
    assert.equal(other.adoptCheckpoint(squad.id, { source: retired, destination: { ...fresh, worker: c },
      expectedRevision: 2 }), false);
    assert.equal(adopt(fresh), false);
    assert.equal(other.revision(squad.id, a), undefined);
    assert.equal(other.revision(squad.id, b), 3);
    assert.deepEqual([...other.observeRoster(squad.id, b, []).dead], [commander]);
    assert.equal(other.begin(squad.id, { source: b, destination: a, expectedRevision: 3, checkpoint }), undefined);
  } finally { db.close(); other.close(); }
});

test('only the verified source and destination proofs can commit the current lease', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-squad-authority-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'authority.sqlite');
  const host = openSquadAuthority(path), observer = openSquadAuthority(path);
  try {
    host.register(squad, source);
    assert.throws(() => observer.register(squad, destination), /UNIQUE/);
    const options = { source, expectedRevision: 1, destination, checkpoint };
    assert.equal(observer.revision(squad.id, source), 1);
    assert.equal(observer.revision(squad.id, { ...source, world: key('3') }), undefined);
    assert.equal(observer.begin(squad.id, { ...options, expectedRevision: 2 }), undefined);
    const lease = host.begin(squad.id, options);
    assert.ok(lease);
    const rival = { id:key('f'), commander:key('9'), members:[key('9'), key('d')] };
    assert.throws(() => observer.register(rival,destination), /UNIQUE/);
    assert.equal(host.inspect(rival.id),undefined);
    observer.register({...rival,members:[rival.commander]},destination);
    assert.equal(host.revision(rival.id,destination),1);
    assert.equal(observer.begin(squad.id, options), undefined);
    for (const worker of [source, destination]) assert.equal(observer.revision(squad.id, worker), undefined);

    const retired = { worker: source, state: 'retired', lease, checkpoint, squad };
    const staged = { worker: destination, state: 'staged', lease, checkpoint, squad };
    for (const [retirement, importProof] of [
      [{ ...retired, state: 'active' }, staged],
      [retired, { ...staged, state: 'active' }],
      [retired, { ...staged, worker: { ...destination, world: key('3') } }],
      [{ ...retired, lease: 'stale' }, staged],
      [retired, { ...staged, checkpoint: 'f'.repeat(64) }],
      [retired, { ...staged, squad: { ...squad, commander: key('c') } }],
      [retired, { ...staged, squad: { ...squad, members: [commander, key('d')] } }],
    ]) {
      assert.equal(observer.reconcile(squad.id, lease, { source: retirement, destination: importProof }), false);
      assert.equal(host.inspect(squad.id).transfer.lease, lease);
    }
    assert.equal(observer.reconcile(squad.id, 'stale', { source: retired, destination: staged }), false);
    assert.equal(observer.reconcile(squad.id, lease), false);
    assert.equal(observer.reconcile(squad.id, lease, { source: retired, destination: staged }), true);
    assert.equal(host.reconcile(squad.id, lease, { source: retired, destination: staged }), false);
    assert.equal(host.revision(squad.id, source), undefined);
    assert.equal(host.revision(squad.id, destination), 2);
    assert.equal(host.revision(squad.id, { ...destination, world: key('3') }), undefined);
  } finally {
    observer.close();
    host.close();
  }
});

test('concurrent fixture worlds recover a handoff without duplicate authority or partial roster', { timeout: 15000 }, async () => {
  const report = await runSquadReconciliation();
  assert.deepEqual(report.samples.map((sample) => sample.visible), [
    ['l01_escape'], [], [], [], [], ['l02_garbage'],
  ]);
  assert.equal(report.revision, 2);
  assert.equal(report.members, 3);
});

test('legacy rosters reserve all members after reopening and conflicting backfills fail closed', t=>{
  const directory = mkdtempSync(join(tmpdir(),'zonem-squad-upgrade-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const path=join(directory,'authority.sqlite');
  const first=openSquadAuthority(path);
  try { first.register(squad,source); } finally { first.close(); }
  const rival={id:key('7'), commander:key('8'), members:[key('8'),key('d')]};
  const legacy=(duplicate)=>{
    const db=new DatabaseSync(path);
    try {
      db.exec('DROP TRIGGER index_squad_authority_members; DROP TABLE squad_authority_members;');
      if (duplicate) db.prepare('INSERT INTO squad_authority(id,roster,owner_level,owner_world,revision) VALUES(?,?,?,?,1)')
        .run(rival.id,JSON.stringify(rival),destination.level,destination.world);
    } finally {db.close();}
  };
  legacy(false);
  const upgraded=openSquadAuthority(path);
  try {
    assert.throws(()=>upgraded.register(rival,destination),/UNIQUE/);
    assert.equal(upgraded.revision(squad.id,source),1);
  } finally { upgraded.close(); }
  legacy(true);
  for(let retry=0;retry<2;retry++) assert.throws(()=>openSquadAuthority(path),/UNIQUE/);
});
