import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShotHistory, runShotRewind, selectHistoricalShot } from '../harness/shot-rewind.mjs';

const pose = { id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };
const ray = [0, 1.25, 0, 0, 0, 1];
const geometry = { clearShot: () => true };
const npc = (x, fields) => ({ id: 'stalker', lifetime: 'worker:1', section: 'stalker', kind: 's', hp: 1, x, y: 0, z: 12, ...fields });

function select(samples, options = {}) {
  const history = createShotHistory();
  for (const [at, ...rows] of samples) assert.ok(history.push(at, rows));
  return selectHistoricalShot({ history, pose, ray, geometry, viewAt: 150, receivedAt: 400, dispatchAt: 450, ...options });
}

const crossing = [[100, npc(-0.3)], [200, npc(0.3)], [350, npc(0.5)], [450, npc(0.65)]];

test('one server-estimated historical pose can recover an intended crossing', () => {
  assert.deepEqual(select(crossing), { target: 'stalker', reason: 'historical-contact', rewindMs: 250 });
  assert.equal(select(crossing, { viewAt: 401 }).reason, 'future-or-invalid-time');
  assert.equal(select(crossing, { viewAt: -251 }).reason, 'stale-shot');
  assert.equal(select(crossing, { dispatchAt: 751 }).reason, 'stale-shot');
  assert.equal(select(crossing, { viewAt: 375 }).reason, 'missing-history', 'Cannot bracket with data first ingested after receipt');
  assert.equal(select(crossing, { pose: { ...pose, level: 'l02_garbage' } }).reason, 'wrong-zone-or-missing-geometry');
  assert.equal(select(crossing, { ray: [8, 1.25, 0, 0, 0, 1] }).target, null);
  assert.equal(select(crossing, { viewAt: 350 }).reason, 'historical-miss');
});

test('new arrivals, identity reuse, removal, death and nearer contacts fail closed', () => {
  assert.equal(select([[100], [200, npc(0)], ...crossing.slice(2)]).reason, 'unpaired-history-contact');
  assert.equal(select([[100], [200], ...crossing.slice(2)]).target, null);
  assert.equal(select([...crossing.slice(0, 3), [450, npc(0.65, { lifetime: 'worker:2' })]]).reason, 'lost-or-changed-lifetime');
  assert.equal(select([...crossing.slice(0, 2), [350], crossing[3]]).reason, 'lost-or-changed-lifetime');
  assert.equal(select([...crossing.slice(0, 2), [350, npc(0.5, { hp: 0 })], crossing[3]]).reason, 'dead-target');
  assert.equal(select([...crossing.slice(0, 3), [450, npc(1.5)]]).reason, 'displacement');
  assert.equal(select([...crossing.slice(0, 3), [450, npc(0.65), npc(0, { id: 'new', lifetime: 'worker:3', z: 8 })]]).reason, 'different-victim');
  assert.equal(select(crossing, { geometry: { clearShot: (_, row) => row.x < 0.4 } }).reason, 'obstructed-endpoint');
  assert.equal(select([[100, npc(0)], [200, npc(0)], [500, npc(0)]], { dispatchAt: 500 }).reason, 'missing-history');
});

test('history bounds frames and isolates its trusted samples from mutation', () => {
  const history = createShotHistory();
  const row = npc(0);
  for (let i = 0; i < 100; i++) assert.ok(history.push(i * 20, [row]));
  row.x = 3;
  assert.equal(history.getFrames().length, 32);
  assert.equal(history.getFrames().at(-1).byId.get(row.id).x, 0);
  assert.equal(history.push(1980, [row]), false);
  assert.equal(history.push(2020, [row, row]), false);
  assert.equal(history.push(2020, Array(113).fill(row)), false);
});

test('rendered aim, production dispatch and historical contact report both recoveries and false credits', async () => {
  const { profiles } = await runShotRewind();
  assert.equal(Object.keys(profiles).length, 5);
  assert.ok(profiles.relay60.historicalHits > profiles.relay60.productionHitsDispatched);
  assert.ok(profiles.relay60Slow.lostBetweenFireAndReceipt > 0);
  assert.ok(profiles.clean.lostWithInterpolation > 0);
  assert.ok(profiles.gap.maxSendToReceiptMs > profiles.jitter.maxSendToReceiptMs);
  assert.ok(profiles.clean.historicalWrongHits > 0, 'History cannot be called accurate solely on centered shots');
  for (const profile of Object.values(profiles)) {
    assert.equal(profile.aimed, 23);
    assert.equal(profile.deliberateMisses, 46);
    assert.ok(profile.productionHitsDispatched <= profile.aimed - profile.missesAtReceipt);
  }
});
