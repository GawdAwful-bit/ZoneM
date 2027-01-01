import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeClockAlignmentProgress } from '../harness/clock-alignment.mjs';
import { stockForecast, watchAlignedStockEvent } from '../harness/clock-alignment-watch.mjs';

const epoch = '1'.repeat(29);
const time = Date.UTC(2018, 9, 25, 11, 14, 16, 716);
const stockBase = [2018, 10, 25, 9, 0, 39, 522];
const schedule = delta => ({ last: stockBase, delta });

function parts(ms) {
  const date = new Date(ms);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(),
    date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()];
}

function view(ms = time, active = null, anchor = null) {
  return { status: 'ready', gameTime: parts(ms), source: { epoch, level: 'l01_escape' },
    emission: { active: active === 'emission', startedAt: active === 'emission' ? parts(anchor) : null, schedule: schedule(52_258) },
    psiStorm: { active: active === 'psiStorm', startedAt: active === 'psiStorm' ? parts(anchor) : null, schedule: schedule(52_054) } };
}

function basis(ms, sequence, factor = 6) {
  return { status: 'ready', gameTime: parts(ms), sequence, factor, normalFactor: 6, emission: false, psiStorm: false };
}

test('forecast reads the stock countdown across dates and stays advisory at non-stock rates', () => {
  const now = view();
  const expected = [
    { kind: 'psiStorm', due: '2018-10-25T23:28:13.522Z', remainingGameMs: 44_036_806, estimatedWallSeconds: 7340 },
    { kind: 'emission', due: '2018-10-25T23:31:37.522Z', remainingGameMs: 44_240_806, estimatedWallSeconds: 7374 },
  ];
  assert.deepEqual(stockForecast(now, basis(time, 1)), expected);
  assert.equal(stockForecast(now, basis(time, 1, 5.4)), undefined);
  assert.equal(stockForecast(view(time, 'emission', time), basis(time, 1)), undefined);
  now.psiStorm.schedule.delta += 3600;
  assert.equal(stockForecast(now, basis(time, 1))[1].due, '2018-10-26T00:28:13.522Z');
});

test('9,300 seconds of stock waiting keeps bounded evidence, preserves drift and samples faster near due', () => {
  let wall = 0, heartbeats = 0;
  const report = {};
  const watch = watchAlignedStockEvent({ report, now: () => wall, eventSeconds: 9300,
    checkpoint(phase) { assert.equal(phase, 'waiting-for-natural-event'); heartbeats++; } });
  watch.save('waiting-for-natural-event');
  let faster = false;
  for (let sample = 1; wall <= 9_300_000; sample++, wall += 250) {
    const stock = time + wall * 6, lag = 3000 + wall / 350;
    const src = basis(stock, sample, wall === 900_000 ? 5.4 : 6);
    const peer = basis(stock - lag, sample);
    const decision = lag > 20_000 ? 'calendar-skew' : src.factor === 6 ? 'aligned' : 'rate-mismatch';
    watch.observe(view(stock), src, peer, decision);
    if (wall < 7_000_000 && src.factor === 6) assert.equal(watch.interval(), 200);
    if (wall > 7_335_000 && wall < 7_340_000) faster ||= watch.interval() === 50;
  }
  assert.equal(heartbeats, 156);
  assert.equal(report.activeWait.pairs, 37_201);
  assert.ok(report.activeWait.worstSkew.signedSkewMs > 20_000);
  assert.equal(report.activeWait.lastNonStockIdlePair.source.factor, 5.4);
  assert.equal(report.activeWait.firstForecast[0].estimatedWallSeconds, 7340);
  assert.equal(report.activeWait.latestForecast[0].estimatedWallSeconds, 0);
  assert.ok(faster && JSON.stringify(report).length < 4500);
});

test('a first natural start that goes out of window or changes cannot be replaced by a later event', () => {
  const report = {};
  const watch = watchAlignedStockEvent({ report, now: () => 0, eventSeconds: 9300, checkpoint() {} });
  watch.observe(view(time, 'psiStorm', time), undefined, undefined, 'unavailable');
  watch.observe(view(time + 20_000, 'psiStorm', time), undefined, undefined, 'calendar-skew');
  assert.throws(() => watch.observe(view(time + 20_001, 'psiStorm', time), undefined, undefined, 'calendar-skew'), /20-game-second/);
  assert.throws(() => watch.observe(view(time + 21_000, 'emission', time + 21_000), undefined, undefined, 'aligned'), /first natural.*changed/);
  assert.equal(report.activeWait.firstNaturalEvent.psiStorm.active, true);
});

test('an apparent reload or backward native clock stops the same-boot wait', () => {
  const report = {};
  const watch = watchAlignedStockEvent({ report, now: () => 0, eventSeconds: 9300, checkpoint() {} });
  watch.observe(view(), basis(time, 10), basis(time, 20), 'aligned');
  assert.throws(() => watch.observe(view(time + 1000), basis(time + 1000, 11), basis(time - 1000, 21), 'aligned'),
    /moved backward/);
});

test('the last complete progress snapshot survives a refused update without accumulating reports', t => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-alignment-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'clock-alignment-progress.json');
  const report = { workers: { l01_escape: { epoch } }, pairs: Array(512).fill('not in progress'),
    emissionBasis: { activeWait: { elapsedSeconds: 1, budgetSeconds: 9300 } } };
  writeClockAlignmentProgress(path, report, 'waiting-for-natural-event');
  report.emissionBasis.activeWait.elapsedSeconds = 61;
  writeClockAlignmentProgress(path, report, 'waiting-for-natural-event');
  const progress = readFileSync(path, 'utf8');
  assert.equal(JSON.parse(progress).emissionBasis.activeWait.elapsedSeconds, 61);
  assert.equal(JSON.parse(progress).pairs, undefined);
  report.emissionBasis.activeWait.extra = 'x'.repeat(33_000);
  assert.throws(() => writeClockAlignmentProgress(path, report, 'active-proof-failed'), /evidence bound/);
  assert.deepEqual(readdirSync(dir), ['clock-alignment-progress.json']);
  assert.equal(readFileSync(path, 'utf8'), progress);
});
