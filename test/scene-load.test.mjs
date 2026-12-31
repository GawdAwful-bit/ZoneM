import assert from 'node:assert/strict';
import test from 'node:test';
import { runSceneLoad } from '../harness/scene-load.mjs';

test('real TCP compares scene traffic and caps NPC interest at both cadences', { timeout: 20000 }, async () => {
  const report = await runSceneLoad({ clients: 4, npcs: 120, seconds: 2, ref: 'HEAD' });
  assert.match(report.revision, /^[a-f0-9]{40}$/);
  assert.deepEqual(report.phases.map(({ intervalMs }) => intervalMs), [250, 165]);
  for (const phase of report.phases) {
    assert.equal(phase.expectedNpcs, 112);
    assert.equal(phase.expectedPeers, 3);
    assert.equal(phase.server.online, 4);
    assert.match(phase.server.version, /^\d+\.\d+\.\d+/);
    assert.equal(phase.server.rejected, 0);
    assert.equal(phase.server.skipped, 0);
    assert.equal(phase.server.populationView.calls, phase.aggregate.responses);
    assert.ok(phase.server.tick > 0 && phase.server.moves > 0);
    assert.ok(phase.byClient.every(({ responses, sceneUpBps, sceneDownBps }) =>
      responses > 0 && sceneUpBps > 0 && sceneDownBps > 0));
    assert.equal(phase.meanPerClient.sceneDownBps, phase.aggregate.sceneDownBps / 4);
    assert.ok(phase.aggregate.maxSceneFrameBytes < 32 * 1024);
    assert.ok(phase.aggregate.totalDownBps > phase.aggregate.sceneDownBps);
  }
  assert.ok(report.phases[1].aggregate.responses > report.phases[0].aggregate.responses);
  assert.ok(report.sceneDownBpsRatio >= 1.3 && report.sceneDownBpsRatio <= 1.8);
});

test('scene benchmark rejects workloads outside the local fixture bounds', async () => {
  await assert.rejects(runSceneLoad({ clients: 65 }), /clients/);
  await assert.rejects(runSceneLoad({ npcs: 257 }), /npcs/);
  await assert.rejects(runSceneLoad({ seconds: 31 }), /seconds/);
  await assert.rejects(runSceneLoad({ ref: '--help' }), /Git ref/);
});
