import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runLoopback, runReplay } from '../harness/replay.mjs';

test('replay is repeatable and converges on the same pose across fault profiles', () => {
  const report = runReplay(37);
  assert.deepEqual(report, runReplay(37));
  assert.notDeepEqual(report.scenarios.baseline.final.pose, runReplay(38).scenarios.baseline.final.pose);
  assert.doesNotThrow(() => runReplay(0));
  assert.doesNotThrow(() => runReplay(0xffffffff));
  assert.throws(() => runReplay(-1), /unsigned 32-bit integer/);

  const { baseline, jitter, loss, slow, reconnect, combined } = report.scenarios;
  for (const scenario of Object.values(report.scenarios)) {
    assert.equal(scenario.final.sourceTick, report.traceTicks);
    assert.deepEqual(scenario.final.pose, baseline.final.pose);
    assert.equal(scenario.errorsM.ackAligned.max, 0);
    assert.equal(scenario.errorsM.correction.samples, 1);
    assert.ok(scenario.errorsM.correction.max > 70);
    assert.ok(scenario.traffic.maxFrameBytes <= report.limits.frameBytes);
    assert.ok(scenario.traffic.peakWriterBytes <= report.limits.writerBytes);
    assert.ok(scenario.traffic.peakPendingBytes <= report.limits.downlinkBytes);
    assert.ok(scenario.traffic.peakUplinkBytes <= report.limits.uplinkBytes);
    assert.equal(scenario.traffic.frames, scenario.traffic.delivered + scenario.traffic.abandonedFrames);
  }
  assert.equal(baseline.traffic.skipped, 0);
  assert.equal(baseline.errorsM.replicaLag.p95, 0);
  assert.ok(jitter.errorsM.replicaLag.p95 > baseline.errorsM.replicaLag.p95);
  assert.ok(jitter.traffic.peakPendingBytes > baseline.traffic.peakPendingBytes);
  assert.ok(loss.inputs.dropped > 0);
  assert.ok(loss.inputs.older > 0 && loss.inputs.older < loss.inputs.stale);
  assert.equal(loss.inputs.stale, loss.inputs.injectedStale);
  assert.ok(slow.traffic.skipped > 0);
  assert.ok(slow.traffic.bytes < baseline.traffic.bytes);
  assert.ok(slow.recoveryMs.slowReceiver > 0 && slow.recoveryMs.slowReceiver <= 150);
  assert.deepEqual(reconnect.lifecycle, { departures: 1, returns: 1, resumedPoseErrorM: 0 });
  assert.equal(reconnect.inputs.offline, 15);
  assert.equal(reconnect.final.ack, 31);
  assert.ok(combined.traffic.abandonedFrames > 0);
  assert.ok(combined.inputs.abandoned > 0);
  assert.ok(combined.recoveryMs.reconnect > 0 && combined.recoveryMs.reconnect <= 700);
  assert.ok(combined.recoveryMs.slowReceiver > 0 && combined.recoveryMs.slowReceiver <= 1800);
});

test('CLI emits the seeded replay report and rejects invalid seed arguments', () => {
  const cli = fileURLToPath(new URL('../harness/replay.mjs', import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 5000 });
  const replay = invoke('--seed', '37', '--simulation-only');
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), runReplay(37));
  const invalid = invoke('--seed', '4294967296');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /unsigned 32-bit integer/);
});

test('real loopback delivers correction, removes the mover and resumes its accepted pose', { timeout: 10000 }, async () => {
  const report = await runLoopback();
  assert.deepEqual(report, {
    acceptedMoves: 2,
    rejectedMoves: 2,
    correctionM: 82.361977,
    resumedPoseErrorM: 0,
    observerSawDeparture: true,
    observerSawReturn: true,
    resumedAck: 0,
    recoveredAck: 1,
  });
});
