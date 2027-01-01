import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRemotePlayers } from '../harness/remote-player-safety.mjs';

for (const mode of ['visual', 'stock']) {
  test(`crowd ${mode} attachment path limits combat and use to presentation and peer aid`, async () => {
    const report = await auditRemotePlayers(mode);
    assert.equal(report.crowdSlots, 47);
    assert.equal(report.shotsAnimated, 1);
    assert.equal(report.shotsPlayed, 1);
    assert.equal(report.useChecks, 2);
    assert.equal(report.malformedFrames, 5);
    assert.equal(report.savePathsChecked, 12);
    assert.equal(report.forbiddenCalls, 0);
    assert.equal(report[mode === 'stock' ? 'stockRootsCreated' : 'visualRootsCreated'], 118);
    assert.equal(report[mode === 'stock' ? 'visualRootsCreated' : 'stockRootsCreated'], 0);
  });
}

for (const mode of ['unavailable', 'missing-body']) {
  test(`${mode} visual constructor skips the peer without a stock fallback or retained root`, async () => {
    const report = await auditRemotePlayers(mode);
    assert.equal(report.visualRootsCreated, 1);
    assert.equal(report.stockRootsCreated, 0);
    assert.equal(report.orphanedRoots, 0);
    assert.equal(report.forbiddenCalls, 0);
  });
}

test('a constructor exception removes its root and permits rendering on the next level', async () => {
  const report = await auditRemotePlayers('throwing-body');
  assert.deepEqual([report.orphanedRoots, report.recoveredAfterLevelReset], [0, true]);
});
