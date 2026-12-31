import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareWorkerCadence, measureMotion } from '../harness/motion-pacing.mjs';

const renderer = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');

test('active worker publication reduces stalls on ordered round trips with no increase in scene requests',async()=>{
  const {160:active,200:idle}=await compareWorkerCadence(renderer);
  assert.equal(active.cases,24);
  assert.equal(active.requests,idle.requests);
  assert.ok(active.writes>idle.writes && active.writes<=1.52*idle.writes);
  assert.ok(active.stalls<idle.stalls*0.65 && active.worstStallMs<idle.worstStallMs);
  assert.ok(active.slowMs<idle.slowMs && active.p95LagMs+50<idle.p95LagMs);
  assert.equal(active.worstOvershoot+active.worstBackwards+active.missedStops,0);
});

// Measured with the same trace on cb9a446. An unchanged renderer
// fails the burst pause budgets even when its latency and endpoint checks pass.
const budgets = {
  regular: { npc: [3, 51, 491.75, [611, 574], 9.9], peer: [0, 0, 195, [152, 135], 17.1] },
  jitter: { npc: [7, 67, 526.06, [660, 590], 9.9], peer: [28, 118, 222.46, [168, 182], 19.8] },
  burst: { npc: [32, 247, 617.544, [692, 574], 9.9], peer: [93, 147, 287, [152, 182], 19.8] },
  delayed: { npc: [8, 86, 561.31, [778, 590], 9.9], peer: [54, 117, 246, [168, 182], 19.8] },
};

test('irregular Lua replay reduces burst pauses and retains position, heading and stop latency bounds', async () => {
  for (const [profile, actors] of Object.entries(budgets)) {
    const results = await measureMotion(renderer, profile);
    for (const [actor, [stalls, worst, lag, settle, yaw]] of Object.entries(actors)) {
      const motion = results[actor], label = `${profile} ${actor}`;
      assert.ok(motion.stalls <= stalls, `${label} paused frames`);
      assert.ok(motion.worstStallMs <= worst, `${label} longest pause`);
      assert.ok(motion.p95LagMs <= lag, `${label} p95 movement lag`);
      assert.ok(motion.settleMs.every((value, i) => value !== null && value <= settle[i]), `${label} stop settling`);
      assert.ok(motion.maxYawStepDeg <= yaw, `${label} heading response`);
      assert.equal(motion.overshootM, 0, `${label} overshoot`);
      assert.equal(motion.backwardsM, 0, `${label} backwards movement`);
    }
    if (profile === 'burst') {
      assert.ok(results.delivery.npc.longestGapMs >= 500 && results.delivery.npc.collapsed > 0);
      assert.ok(results.delivery.peer.longestGapMs >= 300 && results.delivery.peer.collapsed > 0);
      assert.ok(results.npc.slowMs < 600 && results.peer.slowMs < 1850, 'burst motion must include visible progress');
    }
  }
});

test('mailbox batching and repeated coordinates produce identical Lua metrics on another run', async () => {
  const first = await measureMotion(renderer, 'jitter');
  assert.ok(first.delivery.npc.repeats > 0 && first.delivery.peer.repeats > 0);
  assert.deepEqual(await measureMotion(renderer, 'jitter'), first);
});
