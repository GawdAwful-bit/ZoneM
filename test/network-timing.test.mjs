import assert from 'node:assert/strict';
import test from 'node:test';
import { runNetworkTiming } from '../harness/network-timing.mjs';

test('production bridges converge through compact scenes on a clean loopback', { timeout: 15000 }, async () => {
  const report = await runNetworkTiming({ profile: 'clean' });
  assert.equal(report.baselines, 1);
  assert.equal(report.retries, 0);
  assert.equal(report.heldLines, 0);
  assert.ok(report.compact.referenceFrames > 0 && report.compact.poseFrames > 0 && report.compact.fullRowDeltaFrames > 0);
  assert.ok(report.movement.samples >= 3 && report.npc.samples >= 3);
});

test('ordered delay, jitter and pause converge, then a compact gap requires a new baseline', { timeout: 20000 }, async () => {
  const report = await runNetworkTiming({ profile: 'impaired' });
  assert.ok(report.heldLines > 0);
  assert.ok(report.omittedRevision > 1 && report.omittedRevision % 30 !== 0);
  assert.equal(report.retries, 1);
  assert.equal(report.welcomes, 2);
  assert.equal(report.baselines, 2);
  assert.ok(report.compact.fullRowDeltaFrames > 0);
  assert.ok(report.recoveryMs > 0 && report.recoveryMs <= report.bounds.recoveryMs);
  assert.ok(report.sceneGap.maxMs > 0 && report.sceneGap.maxMs <= report.bounds.sceneGapMs);
});
