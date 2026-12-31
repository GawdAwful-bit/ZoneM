import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Lua } from 'wasmoon-lua5.1';
import { connectSimulation } from '../src/simulation.mjs';
import { parseCounts, planTargets } from '../harness/target-capacity-plan.mjs';
import { alignTargetSample, checkHostExpiry, checkRemoval, parseTargetPublication, parseTargetStatus,
  summarizeCoverage } from '../harness/target-capacity-status.mjs';

const level = 'l01_escape';
const plan = Array.from({ length: 32 }, (_, i) => ({ id: `probe-${i}`, level, x: i * 24, y: -3, z: -20 }));
const key = (index) => (index + 1).toString(16).padStart(32, 'a');
const wire = (peers) => ['42', ...peers.map((pose, i) =>
  `${key(i)} ${pose.x.toFixed(4)} ${pose.y.toFixed(4)} ${pose.z.toFixed(4)}`), 'strike-origin 1', 'END', ''].join('\n');
const ready = (id, engine) => ({ id, engine, state: 'ready', delta: 0.125, error: null });

test('plans deterministic graph positions with pairwise spacing and rejects incomplete plans', () => {
  let nodeId = 0;
  const geometry = { stats: { nodes: 512 }, nearestNode: (pose) => ({ ...pose, id: nodeId++, links: [1, null] }) };
  const crossTable = Buffer.alloc(1024);
  crossTable.writeUInt16LE(360);
  const peers = planTargets(geometry, 32, 20, crossTable);
  assert.equal(peers.length, 32);
  assert.equal(peers[0].gameVertex, 360);
  assert.equal(new Set(peers.map((peer) => peer.id)).size, 32);
  for (const [i, peer] of peers.entries()) for (const other of peers.slice(i + 1)) {
    assert.ok(Math.hypot(peer.x - other.x, peer.z - other.z) >= 20);
  }
  nodeId = 0;
  assert.deepEqual(planTargets(geometry, 16, 20, crossTable), peers.slice(0, 16));
  assert.throws(() => planTargets(geometry, 16, 20, Buffer.alloc(4)), /different node counts/);
  assert.throws(() => planTargets({ nearestNode: () => ({ links: [null] }) }, 32), /only 0 of 32/);
  assert.deepEqual(parseCounts('32,8'), [32, 8]);
  for (const invalid of ['8,8', '8, 16', '08', '24', '']) assert.throws(() => parseCounts(invalid), /distinct/);
});

test('status evidence requires the full matching cohort, unique live engines and bounded placement error', () => {
  const published = parseTargetPublication(wire(plan.slice(0, 3)));
  const first = `${key(0)} 38 true 1.25e-1 nil\n`;
  const second = `${key(1)} nil nil nil nil\n`;
  const third = `${key(2)} 41 false nil offline_or_dead\n`;
  const light = row=>row.trimEnd()+' light\n';
  assert.equal(parseTargetStatus(light(first)).get(key(0)).light,true);
  for(const invalid of [light(second),light(third),light(light(first)),light(first).replace(' light',' lit')])
    assert.equal(parseTargetStatus(invalid),undefined);
  const status = parseTargetStatus(first + second + third);
  assert.deepEqual(alignTargetSample(published, status, plan).worker, [ready('probe-0', 38),
    { id: 'probe-1', state: 'unselected', engine: null, delta: null, error: null },
    { id: 'probe-2', state: 'failed', engine: 41, delta: null, error: 'offline_or_dead' }]);
  assert.equal(alignTargetSample(published, parseTargetStatus(first + second), plan).worker, null);
  assert.equal(alignTargetSample(published, parseTargetStatus(first + second + third.replace(key(2), key(3))), plan).worker,
    null);
  assert.equal(parseTargetStatus(first + second + third.trimEnd()), undefined);
  assert.equal(parseTargetStatus(first + first.replace(key(0), key(1))), undefined);
  assert.equal(parseTargetStatus(first.replace('1.25e-1', '0.66')).get(key(0)).state, 'pending');
  assert.equal(parseTargetPublication(wire(plan.slice(0, 3)).replace('END\n', 'EN')), undefined);
  assert.throws(() => alignTargetSample(published, status, plan.slice(0, 1)), /Unexpected or duplicate pose/);
});

test('an eight-peer success never satisfies a 16- or 32-peer request, even with rotating sets', () => {
  const wave = (peers, at, revision) => ({ at, revision, sent: peers.map(({ id }) => id),
    worker: peers.map(({ id }, i) => ready(id, 100 + i)) });
  const eight = plan.slice(0, 8);
  const steady = [0, 500, 1100].map((at, i) => wave(eight, at, i + 1));
  assert.equal(summarizeCoverage(eight, steady).fullCoverage, true);
  assert.equal(summarizeCoverage(eight, steady.map((sample, i) => ({ ...sample, at: i * 10 }))).fullCoverage, false);
  for (const count of [16, 32]) {
    const coverage = summarizeCoverage(plan.slice(0, count), steady);
    assert.equal(coverage.requested, count);
    assert.equal(coverage.maxReady, 8);
    assert.equal(coverage.fullCoverage, false);
    assert.equal(coverage.neverPublished.length, count - 8);
    const rotating = Array.from({ length: count / 8 }, (_, i) => [...Array(3)].map((_, j) =>
      wave(plan.slice(i * 8, (i + 1) * 8), j * 500 + i * 1500, i * 3 + j + 1))).flat();
    assert.equal(summarizeCoverage(plan.slice(0, count), rotating).insufficientReadiness.length, 0);
    assert.equal(summarizeCoverage(plan.slice(0, count), rotating).fullCoverage, false);
  }
});

test('explicit departure, producer TTL, and worker TTL have distinct evidence requirements', () => {
  const row = (at, sent, worker, revision = 4) => ({ at, sent, worker, revision });
  const removal = [row(100, ['stale'], [ready('stale', 100)]), row(1400, ['stale'], null), row(1600, [], null),
    row(1780, [], [])];
  assert.deepEqual(checkRemoval(removal, 'stale', 0, 'stale', true), {
    id: 'stale', kind: 'stale', wasReady: true, wireMs: 1600, workerMs: 1780, passed: true,
  });
  assert.equal(checkRemoval(removal, 'leaving', 0, 'leave', true).passed, true);
  assert.equal(checkRemoval(removal, 'stale', 400, 'stale', true).passed, true);
  assert.equal(checkRemoval(removal, 'stale', 500, 'stale', true).passed, false);
  assert.equal(checkRemoval(removal.slice(0, 3), 'stale', 0, 'stale', true).passed, false);
  assert.equal(checkRemoval(removal, 'stale', 0, 'stale', false).passed, false);

  const expiry = [row(100, ['still-published'], [ready('still-published', 120)]),
    ...[1700, 1820, 1940].map((at) => row(at, ['still-published'], []))];
  assert.equal(checkHostExpiry(expiry, 4, 0).passed, true);
  assert.equal(checkHostExpiry(expiry.slice(1), 4, 0).passed, false);
  assert.equal(checkHostExpiry([...expiry, row(2040, ['still-published'], [])], 3, 0).passed, false);
  assert.equal(checkHostExpiry([...expiry, expiry[0]], 4, 0).passed, false);
});

test('production connector publishes only eight, backfills on leave or expiry and freezes on close', (t) => {
  const base = tmpdir();
  const dir = mkdtempSync(join(base, 'zonem-target-capacity-'));
  assert.equal(dirname(dir), base);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = t.mock.method(performance, 'now', () => 10000);
  const makeTimer = globalThis.setInterval;
  let poll;
  const timer = t.mock.method(globalThis, 'setInterval', (tick, ms) => {
    poll = tick;
    const timer = makeTimer(tick, ms);
    clearInterval(timer);
    return timer;
  });
  const link = connectSimulation(dir, level, { npcCombat: true });
  timer.mock.restore();
  t.after(() => link.close());
  const read = () => parseTargetPublication(readFileSync(join(dir, 'targets.txt'), 'utf8'));
  const sent = (frame) => alignTargetSample(frame, undefined, plan).sent;
  const tick = (at) => { now.mock.mockImplementation(() => at); poll(); return read(); };

  for (const peer of plan) link.defend(peer, 10000, false);
  const first = tick(10000);
  assert.deepEqual(sent(first), plan.slice(0, 8).map(({ id }) => id));
  link.leave(plan[0].id);
  assert.deepEqual(sent(tick(10100)), plan.slice(1, 9).map(({ id }) => id));
  for (const peer of plan.slice(2)) link.defend(peer, 11400, false);
  assert.deepEqual(sent(tick(11501)), plan.slice(2, 10).map(({ id }) => id));
  const frozen = read();
  link.close();
  assert.deepEqual(read(), frozen);
});

test('production host parser accepts up to 32 and refuses oversized complete batches', async () => {
  const lua = await Lua.create();
  try {
    const source = readFileSync(new URL('../dedicated/zonem_host.script', import.meta.url), 'utf8');
    await lua.doString(`${source}\nfunction capacity_test(raw) local _, rows = parse_target_snapshot(raw); return rows and #rows or 0 end`);
    for (const count of [8, 9, 16, 32, 33]) {
      lua.ctx.capacityInput = wire([...plan, {...plan[0],x:1000}].slice(0, count));
      assert.equal(await lua.doString('return capacity_test(capacityInput)'), count <= 32 ? count : 0);
    }
  } finally {
    lua.global.close();
  }
});
