import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { inspectAdmission, runSquadSeedAdmission } from '../harness/squad-seed-admit.mjs';
import { openStoryWorld } from '../src/migration.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';

const darkscape = 'k01_darkscape';
const section = 'sim_default_stalker_0';
const key = value => value.repeat(32);

test('constructed focus fixture strips a target edge into a withheld squad row', t => {
  const temp = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temp, 'zonem-seed-admit-target-'));
  const path = join(directory, 'world.sqlite');
  const source = join(directory, 'owner'), clone = join(directory, 'clone');
  mkdirSync(source);
  mkdirSync(clone);
  t.after(() => {
    assert.equal(dirname(realpathSync(directory)), temp);
    rmSync(directory, { recursive: true, force: true });
  });
  const authority = openSquadAuthority(path);
  const owner = authority.worker(darkscape, source), unowned = authority.worker(darkscape, clone);
  const group = key('a'), death = key('b'), leader = key('c');
  authority.register({ id: group, commander: death, members: [death, leader] }, owner);
  authority.close();
  const epoch = '1'.repeat(29), body = `e21_${epoch}`, live = `e22_${epoch}`, control = `e60_${epoch}`;
  const frame = { sequence: 1, evidence: [{ lifetime: body }, { lifetime: live }], raw:
    `1 squad-v1 ${epoch}\nn ${body} 1 0 0 0 0 s ${section} actors/model - squad=${group}:${death}:dead\n` +
    `n ${live} 2 0 0 0 1 s ${section} actors/model - squad=${group}:${leader}:${leader}:${leader}\n` +
    `n ${control} 3 0 0 0 1 s ${section} actors/model ${live} squad=-\nEND\n` };
  const world = openStoryWorld(path, { squadTracking: true, squadSeed: { branches: [owner, unowned], cohorts: [{ group, roster: [
    { section, member: death, engineId: 21 }, { section, member: leader, engineId: 22 },
  ] }] } });
  try {
    const [denied] = inspectAdmission(world, clone, unowned, epoch, [frame], 0);
    const [accepted] = inspectAdmission(world, source, owner, epoch, [frame], 2);
    assert.deepEqual([denied.incomingTrackedTargets, denied.withheldTargets, denied.targetEdgesPreserved], [1, 1, 0]);
    assert.deepEqual([accepted.incomingTrackedTargets, accepted.withheldTargets, accepted.targetEdgesPreserved], [1, 0, 1]);
  } finally { world.close(); }
});

test('projects original native frames under archived and newly registered authority without moving ownership', {
  skip: !['.local/cohort330/report.json', '.local/seed376/population-native-2.txt'].every(existsSync),
}, t => {
  const local = realpathSync('.local'), temporary = mkdtempSync(join(local, 'squad-seed-admit-test-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(temporary)), local);
    rmSync(temporary, { recursive: true, force: true });
  });
  const options = { cohort: '.local/cohort330', native: '.local/seed376', work: join(temporary, 'admit') };
  const result = runSquadSeedAdmission(options);
  assert.equal(result.ownershipTransferAttempted, false);
  assert.equal(result.archiveReservation, 'pending');
  assert.deepEqual(result.capture.map(row => row.sequence), [10, 11]);
  assert.deepEqual(result.archivedRefusal.map(row => row.trackedPublished), [0, 0]);
  assert.deepEqual(result.freshAdmission.map(row => row.trackedPublished), [3, 3]);
  assert.deepEqual(result.freshAdmission.map(row => row.corpses), [1, 1]);
  assert.deepEqual(result.freshAdmission, result.freshReopened);
  assert.deepEqual(result.archivedRefusal, result.archivedReopened);
  assert.ok([...result.freshAdmission, ...result.archivedRefusal].every(row => row.ordinaryPublished === 37 &&
    row.storyPublished === 2 && row.incomingTrackedTargets === 0 && row.targetEdgesPreserved === 2));
  assert.deepEqual(result.archivedAuthority.map(row => row.revision), [3, 2]);
  assert.deepEqual(result.freshAuthority.map(row => row.revision), [2, 1]);
  assert.ok(result.archivedAuthority.every(row => row.ownerLevel === 'l02_garbage' && row.recordedStaleAuthoritiesDenied));
  assert.ok(result.freshAuthority.every(row => row.ownerLevel === darkscape));
  assert.throws(() => runSquadSeedAdmission({ ...options, work: join(options.native, 'must-not-be-created') }), /separate archive/);
});
