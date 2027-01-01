import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveSquadSeedReplay, renderSeedReplayFrame, runSquadSeedReplay } from '../harness/squad-seed-replay.mjs';
import { createPopulation } from '../src/population.mjs';

const source = '.local/cohort330';
const reportPath = join(source, 'report.json');
const native = { skip: !existsSync(reportPath) };

test('constructed frame marks the seeded death on the adopted branch and keeps the clone alive', () => {
  const group = 'a'.repeat(32), first = 'b'.repeat(32), second = 'c'.repeat(32);
  const fixture = { cohorts: [{ group, squad: { commander: first }, roster: [
    { member: first, engineId: 102, section: 'sim_default_stalker_0' },
    { member: second, engineId: 103, section: 'sim_default_stalker_0' },
  ] }], deadId: 102, currentCommander: 103 };
  const control = 'n e204_777 1 2 3 0 1 s sim_default_stalker_0 actors/model -'.split(' ');
  const boot = '9'.repeat(29), prefix = 'e'.repeat(24);
  const render = (role, mode) => renderSeedReplayFrame(fixture, control, { role, mode, boot, prefix });
  const receiver = render('receiver', 'canonical');
  assert.ok(receiver.text.includes(`squad=${group}:${first}:dead\n`));
  assert.ok(receiver.text.includes(`squad=${group}:${second}:${second}:${second}\n`));
  assert.ok(receiver.text.endsWith(`${receiver.tracked[0]} squad=-\nEND\n`));
  const alias = render('independent', 'alias');
  assert.ok(alias.text.includes(`${prefix}00000000:${prefix}00000001:${prefix}00000001:`));
  assert.equal(alias.text.includes(':dead'), false);
  const legacy = createPopulation('l02_garbage');
  const stripped = receiver.text.replace(` squad-v1 ${boot}`, '').replace(/ squad=[^\n]+/g, '');
  assert.equal(legacy.ingest(stripped, 1), true);
  assert.equal(legacy.get(receiver.tracked[0], 1).hp, 0);
});

test('derives the real six-slot catalogue and rejects altered lineage or native observations', native, () => {
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const { seed } = deriveSquadSeedReplay(report);
  assert.deepEqual(seed.cohorts.map(row => row.roster.length), [3, 3]);
  assert.equal(new Set(seed.branches.map(row => row.world)).size, 3);
  assert.ok(seed.cohorts.every(row => row.roster.every(member => !Object.hasOwn(member, 'lifetime'))));
  for (const change of [
    value => { value.reconciliation.clone.world = value.reconciliation.handoff.destination.world; },
    value => { value.casualty.memberTags[String(value.casualty.nativeVictim)] = '0'.repeat(32); },
    value => { value.reconciliation.lineage.cold.frame.members[0].alive = true; },
    value => { value.reconciliation.lineage.cohort.adoptedAdvancing.auxiliary.members[0].items[0].parentId = 1; },
    value => { value.reconciliation.lineage.batch.destination.first.sequence++; },
  ]) {
    const damaged = structuredClone(report);
    change(damaged);
    assert.throws(() => deriveSquadSeedReplay(damaged));
  }
});

test('runs copied native authority through pre-seed, installed and ordinary reopen paths', native, t => {
  const local = realpathSync('.local');
  const temporary = mkdtempSync(join(local, 'squad-seed-replay-test-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(temporary)), local);
    rmSync(temporary, { force: true, recursive: true });
  });
  const work = join(temporary, 'replay');
  const result = runSquadSeedReplay({ source, work });
  assert.equal(result.verifiedSavePairs, 6);
  assert.equal(result.nativeTrackedPublicationVerified, false);
  assert.ok(Object.values(result.populationEvidence).every(row => row.format === 'legacy' && row.rows > 0 && row.trackedRows === 0));
  assert.ok(Object.values(result.nativeObserverEvidence).every(row => row.primarySequence > 0 && row.auxiliarySequence > 0));
  assert.deepEqual(result.beforeInstall.map(row => row.trackedPublished), [6]);
  assert.deepEqual(result.installed.map(row => row.trackedPublished), [0, 0, 0, 0, 0, 0, 6]);
  assert.ok(result.installed.every(row => row.ordinaryPublished === 1));
  assert.equal(result.installed.at(-1).corpses, 1);
  assert.deepEqual(result.installed, result.reopened);
  assert.ok(existsSync(join(work, 'report.json')));
  assert.throws(() => runSquadSeedReplay({ source, work: join(source, 'must-not-be-created') }), /separate archived/);
});
