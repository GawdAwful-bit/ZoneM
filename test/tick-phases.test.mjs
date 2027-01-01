import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createTickPhaseMetrics, loadConfig } from '../dedicated/server.mjs';

function fixture(t) {
  const parent = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(parent, 'zonem-tick-phases-'));
  t.after(() => {
    const actual = realpathSync.native(root);
    assert.match(relative(parent, actual), /^zonem-tick-phases-[A-Za-z0-9]+$/);
    rmSync(actual, { recursive: true, force: true, maxRetries: 2 });
  });
  return root;
}

const tick = (id, fields = {}) => ({
  tick: id, elapsedMs: 2, lateMs: 0, checkpointMs: null, worldClockMs: null,
  workerClockMs: null, replicationMs: 1.75, ...fields,
});

test('phase measurement config is off by default and accepts an explicit boolean', (t) => {
  const root = fixture(t);
  const file = join(root, 'server.cfg');
  writeFileSync(file, '');
  assert.equal(loadConfig(root).tickPhases, false);
  writeFileSync(file, 'tickPhases=true\n');
  assert.equal(loadConfig(root).tickPhases, true);
  writeFileSync(file, 'tickPhases=yes\n');
  assert.throws(() => loadConfig(root), /tickPhases must be true or false/);
});

test('attributes synchronous cost and deadline lateness separately', () => {
  const metrics = createTickPhaseMetrics(20);
  assert.deepEqual(metrics.summary().phases.checkpointMs, { samples: 0, meanMs: null, maxMs: null });
  metrics.record(tick(1));
  metrics.record(tick(2, {
    elapsedMs: 72, lateMs: 1, checkpointMs: 51, worldClockMs: 1, workerClockMs: 8, replicationMs: 9,
  }));
  metrics.record(tick(3, { lateMs: 62 }));
  const summary = metrics.summary();
  assert.equal(summary.budgetMs, 50);
  assert.equal(summary.ticks, 3);
  assert.equal(summary.overruns, 1);
  assert.equal(summary.lateStarts, 1);
  assert.equal(summary.maxLateMs, 62);
  assert.deepEqual(summary.phases.checkpointMs, { samples: 1, meanMs: 51, maxMs: 51 });
  assert.deepEqual(summary.phases.workerClockMs, { samples: 1, meanMs: 8, maxMs: 8 });
  assert.deepEqual(summary.phases.replicationMs, { samples: 3, meanMs: 4.167, maxMs: 9 });
  assert.equal(summary.longestTick.tick, 2);
  assert.equal(summary.longestTick.otherMs, 3);
  assert.deepEqual(summary.recentPressure.map(({ tick }) => tick), [2, 3]);
  assert.equal(summary.recentPressure[1].checkpointMs, null);
});

test('keeps only eight pressure samples plus the lifetime longest tick', () => {
  const metrics = createTickPhaseMetrics(30);
  metrics.record(tick(1, { elapsedMs: 299, replicationMs: 250 }));
  for (let id = 2; id < 100; id++) metrics.record(tick(id, { lateMs: 70 }));
  const first = metrics.summary();
  assert.deepEqual(first.recentPressure.map(({ tick }) => tick), [92, 93, 94, 95, 96, 97, 98, 99]);
  assert.equal(first.longestTick.tick, 1);
  assert.equal(first.longestTick.replicationMs, 250);
  assert.equal(first.lateStarts, 98);
  assert.equal(first.overruns, 1);
  assert.ok(Buffer.byteLength(JSON.stringify({ tickPhases: first }, null, 2)) < 4096);
  first.recentPressure[0].tick = -1;
  first.longestTick.tick = -1;
  assert.equal(metrics.summary().longestTick.tick, 1);
  assert.equal(metrics.summary().recentPressure[0].tick, 92);
});

test('core and dedicated wiring measure a synthetic worker clock stall in local stats and health', { timeout: 10_000 }, async (t) => {
  const root = fixture(t);
  const core = new URL('../src/server.mjs', import.meta.url);
  const dedicated = new URL('../dedicated/server.mjs', import.meta.url);
  const source = join(root, 'src', 'server.mjs');
  mkdirSync(join(root, 'src'));
  copyFileSync(core, source);
  const coreFixture = pathToFileURL(source);
  const rebaseImports = (text, original) => text.replace(/(from\s+|import\(\s*)(['"])(\.[^'"]+)\2/g,
    (_whole, prefix, quote, specifier) => {
      const url = new URL(specifier, original);
      return `${prefix}${quote}${url.href === core.href ? coreFixture.href : url.href}${quote}`;
    });
  writeFileSync(source, rebaseImports(readFileSync(source, 'utf8'), core));
  const dedicatedFixture = join(root, 'dedicated.mjs');
  writeFileSync(dedicatedFixture, rebaseImports(readFileSync(dedicated, 'utf8'), dedicated));
  const { run } = await import(pathToFileURL(dedicatedFixture));
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  writeFileSync(join(root, 'server.cfg'), `port=${port}\ntickRate=30\noperatorReports=true\ntickPhases=true\n`);
  writeFileSync(join(root, 'accounts.json'), JSON.stringify({ fixture: '0'.repeat(64) }));
  const waitCell = new Int32Array(new SharedArrayBuffer(4));
  let attempts = 0;
  const simulation = {
    ready: () => true,
    syncClock() { if (++attempts === 1) Atomics.wait(waitCell, 0, 0, 70); },
  };
  const app = await run(root, { simulation });
  try {
    const deadline = performance.now() + 5000;
    while (!app.server.stats().tickPhases.phases.workerClockMs.samples && performance.now() < deadline) await delay(25);
    const stats = app.server.stats();
    assert.equal(attempts, 1);
    assert.equal(stats.tickPhases.ticks, stats.tick);
    assert.equal(stats.tickPhases.overruns, stats.overruns);
    const stall = stats.tickPhases.recentPressure.find(({ workerClockMs }) => workerClockMs >= 60);
    assert.ok(stall);
    assert.ok(stall.elapsedMs >= stall.workerClockMs);
    assert.notEqual(stall.checkpointMs, null);
    assert.notEqual(stall.worldClockMs, null);
    assert.ok(stats.tickPhases.phases.replicationMs.samples > 1);
  } finally { await app.stop(); }
  const health = JSON.parse(readFileSync(join(root, 'health.json'), 'utf8'));
  assert.equal(health.status, 'stopped');
  assert.equal(health.tickPhases.overruns, health.overruns);
  assert.ok(health.tickPhases.recentPressure.some(({ workerClockMs }) => workerClockMs >= 60));
  assert.doesNotMatch(JSON.stringify(health), /fixture|0000000000000000/);

  writeFileSync(join(root, 'server.cfg'), `port=${port}\noperatorReports=true\n`);
  const baseline = await run(root);
  try {
    assert.equal(Object.hasOwn(baseline.server.stats(), 'tickPhases'), false);
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(root, 'health.json'), 'utf8')), 'tickPhases'), false);
  } finally { await baseline.stop(); }
});
