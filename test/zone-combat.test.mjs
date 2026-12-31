import assert from 'node:assert/strict';
import test from 'node:test';
import { runZoneCombat, runZoneCombatFixture } from '../harness/zone-combat.mjs';

test('the live-capable probe refuses unmarked or non-loopback fixtures before opening clients', async () => {
  const options = { server: { port: 1, getPlayers: () => [] },
    profiles: { traveller: { id: 'scout' }, observer: { id: 'lookout', host: '192.0.2.1' } },
    workerDirs: { l01_escape: 'cordon', l02_garbage: 'garbage' } };
  await assert.rejects(runZoneCombat(options), /disposable loopback/);
  await assert.rejects(runZoneCombat({ ...options, disposable: true }), /disposable loopback/);
});

test('TCP transfer fences native target keys and strike sequences through rollback, rejoin and restart', { timeout: 15000 }, async (t) => {
  const result = await runZoneCombatFixture({ signal: t.signal });
  assert.deepEqual(result.transfers.map(({ from, arrived, accepted }) => [from, arrived, accepted]), [
    ['l01_escape', 'l01_escape', false], ['l01_escape', 'l02_garbage', true],
    ['l02_garbage', 'l02_garbage', false], ['l02_garbage', 'l01_escape', true],
  ]);
  assert.ok(result.rollback && result.returnRollback && result.rejoin && result.restart && result.cleanup);
  assert.deepEqual(result.strikes.map(({ label, level, seq, source }) => [label, level, seq, source]), [
    ['origin', 'l01_escape', 1, 51],
    ['origin-after-rollback', 'l01_escape', 2, 51],
    ['garbage', 'l02_garbage', 2, 52],
    ['garbage-after-rollback', 'l02_garbage', 3, 52],
    ['garbage-after-rejoin', 'l02_garbage', 4, 52],
    ['garbage-after-restart', 'l02_garbage', 5, 52],
    ['cordon-return', 'l01_escape', 3, 51],
  ]);
  assert.equal(result.isolation.length, 6);
  assert.deepEqual(result.starts, ['l01_escape', 'l02_garbage', 'l02_garbage', 'l01_escape', 'l02_garbage']);
});
