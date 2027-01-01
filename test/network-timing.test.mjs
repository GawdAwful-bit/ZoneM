import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { runNetworkTiming } from '../harness/network-timing.mjs';

function verifyCourse({startX,marker,secondMarker}) {
  assert.ok(Math.abs(marker-startX-1.8)<0.001);
  assert.ok(Math.abs(secondMarker-marker-0.84)<0.001);
}

test('production bridges converge through compact scenes on a clean loopback', { timeout: 15000 }, async () => {
  const report = await runNetworkTiming({ profile: 'clean' });
  verifyCourse(report.course);
  assert.equal(report.baselines, 1);
  assert.equal(report.retries, 0);
  assert.equal(report.heldLines, 0);
  assert.ok(report.compact.referenceFrames > 0 && report.compact.poseFrames > 0 && report.compact.fullRowDeltaFrames > 0);
  assert.ok(report.movement.samples >= 3 && report.npc.samples >= 3);
});

test('ordered delay, jitter and pause converge, then a compact gap requires a new baseline', { timeout: 20000 }, async () => {
  const report = await runNetworkTiming({ profile: 'impaired' });
  verifyCourse(report.course);
  assert.ok(report.heldLines > 0);
  assert.ok(report.omittedRevision > 1 && report.omittedRevision % 30 !== 0);
  assert.equal(report.retries, 1);
  assert.equal(report.welcomes, 2);
  assert.equal(report.baselines, 2);
  assert.ok(report.compact.fullRowDeltaFrames > 0);
  assert.ok(report.recoveryMs > 0 && report.recoveryMs <= report.bounds.recoveryMs);
  assert.ok(report.sceneGap.maxMs > 0 && report.sceneGap.maxMs <= report.bounds.sceneGapMs);
});

test('startup timeout identifies the stalled bridge boundary with counts only', { timeout: 10000 }, async () => {
  const fixture = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (typeof file === 'string' && basename(file) === 'native.txt')
        throw Object.assign(Error('Fixture withholds native mailbox reads'), { code: 'ENOENT' });
      return read(file, ...args);
    };
    syncBuiltinESMExports();
    const { runNetworkTiming } = await import(process.argv[1]);
    try {
      await runNetworkTiming({ profile: 'clean' });
      process.exitCode = 1;
    } catch (error) {
      console.log(error.message);
    }
  `;
  const harness = new URL('../harness/network-timing.mjs', import.meta.url);
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', fixture, harness.href]);
  const prefix = 'Timed out at initial compact movement and scene. ';
  assert.ok(stdout.startsWith(prefix), stdout);
  const diagnostics = JSON.parse(stdout.slice(prefix.length));
  assert.equal(diagnostics.limitMs, 3000);
  assert.ok(diagnostics.elapsedMs >= diagnostics.limitMs && diagnostics.maxPollGapMs > 0);
  assert.ok(diagnostics.population.samples > 0 && diagnostics.server.ticks > 0);
  assert.equal(diagnostics.server.online, 2);
  for (const peer of [diagnostics.alpha, diagnostics.bravo]) {
    assert.ok(peer.actorReads > 0 && peer.nativeWrites > 0);
    assert.equal(peer.nativeReads, 0);
    assert.equal(peer.sceneRows, null);
  }
  assert.equal(diagnostics.relay.sceneRequests, 0);
  assert.equal(diagnostics.relay.deliveredRequests, 0);
  assert.equal(diagnostics.relay.replies, 0);
  assert.doesNotMatch(stdout, /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/i);
});
