import assert from 'node:assert/strict';
import test from 'node:test';
import { runNpcCadence } from '../harness/npc-cadence.mjs';

test('NPC cadence repeats the delayed and duplicated pose trace and measures both stock replicas', async () => {
  const options = { workingOnly: true };
  const first = await runNpcCadence(options);
  assert.deepEqual(await runNpcCadence(options), first);
  assert.equal(first.frameMs, 16);
  assert.equal(first.durationMs, 6528);
  const unique = first.deliveries.filter(({ duplicate }) => !duplicate);
  assert.deepEqual([...new Set(unique.slice(1).map((packet, i) => packet.sentMs - unique[i].sentMs))].sort(), [256, 272, 288]);
  assert.ok(unique.some(({ delayMs }) => delayMs === 128));
  assert.ok(first.deliveries.some(({ duplicate }) => duplicate));
  for (const [i, packet] of first.deliveries.entries()) {
    assert.equal(packet.receivedMs % 16, 0);
    if (i) assert.ok(packet.receivedMs > first.deliveries[i - 1].receivedMs);
    if (packet.duplicate) assert.equal(packet.sequence, first.deliveries[i - 1].sequence);
  }
  assert.deepEqual(Object.keys(first.working.actors), ['stalker', 'dog']);
  for (const summary of Object.values(first.working.actors)) {
    assert.equal(summary.movingFrames, 205);
    assert.equal(summary.pausedFrames, 0);
    assert.equal(summary.worstStallMs % 16, 0);
    assert.ok(summary.worstStallMs <= summary.pausedFrames * 16);
    assert.ok(summary.meanSpeedMps > 0 && summary.speedVarianceM2PerS2 >= 0);
    assert.ok(summary.maxYawStepDeg > 0 && summary.maxYawStepDeg <= 180);
    assert.ok(Number.isInteger(summary.restartDelayMs) && summary.restartDelayMs > 0);
    assert.deepEqual(summary.stops.map(({ atMs }) => atMs), [2192, 5200]);
    assert.ok(summary.stops.every(({ overshootMeters, settledAfterMs }) =>
      overshootMeters === 0 && Number.isInteger(settledAfterMs) && settledAfterMs >= 0 && settledAfterMs <= 600));
  }
});

test('Git HEAD comparison identifies the reviewed source and reports signed deltas without requiring a change', async () => {
  const { working, baseline, workingMinusBaseline } = await runNpcCadence();
  assert.match(baseline.revision, /^[a-f0-9]{40}$/);
  for (const source of [baseline, working]) assert.match(source.sha256, /^[a-f0-9]{64}$/);
  for (const [id, delta] of Object.entries(workingMinusBaseline)) {
    const active = working.actors[id], old = baseline.actors[id];
    assert.equal(delta.pausedFrames, active.pausedFrames - old.pausedFrames);
    assert.equal(delta.worstStallMs, active.worstStallMs - old.worstStallMs);
    assert.equal(delta.speedVarianceM2PerS2, Number((active.speedVarianceM2PerS2 - old.speedVarianceM2PerS2).toFixed(6)));
    assert.deepEqual(delta.overshootMeters, active.stops.map((stop, i) =>
      Number((stop.overshootMeters - old.stops[i].overshootMeters).toFixed(6))));
  }
});
