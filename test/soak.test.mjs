import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDeadline, runHostSoak, sampleWorkerProcess } from '../harness/soak.mjs';
import { cordonSpawn } from '../src/world.mjs';

const cli = fileURLToPath(new URL('../harness/soak.mjs', import.meta.url));

test('progress deadlines expire at the exact monotonic boundary', () => {
  assert.doesNotThrow(() => checkDeadline(499.99, 500, 'move ack'));
  assert.throws(() => checkDeadline(500, 500, 'move ack'), /Timed out waiting for move ack/);
  assert.throws(() => checkDeadline(501, 500, 'map join'), /Timed out waiting for map join/);
});

test('short mixed loopback soak reports progress, completes churn and resumes its reader', { timeout: 12000 }, () => {
  const result = spawnSync(process.execPath, [cli, '--seconds', '1.2', '--clients', '6',
    '--sample-ms', '250', '--churn-ms', '200'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const rows = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].type, 'start');
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].options.clients, 6);
  const samples = rows.slice(1, -1);
  assert.ok(samples.length > 0 && samples.every((row) => row.type === 'sample'));
  const final = rows.at(-1);
  assert.equal(final.type, 'summary');
  assert.equal(final.server.online, 6);
  assert.equal(final.server.rejected, 0);
  assert.ok(final.elapsedMs >= 1200);
  assert.ok(final.server.tick > 0 && final.server.tickHz > 0);
  assert.ok(final.server.bytes > 0 && final.server.snapshotBytesPerSec > 0);
  assert.ok(final.clients.clientRxBytes > 0 && final.clients.clientTxBytes > 0);
  assert.ok(final.clients.fullSnapshots > 0 && final.clients.deltaSnapshots > 0);
  assert.ok(final.clients.acknowledgedMoves > 0 && final.clients.pongs > 0);
  assert.ok(final.clients.churnCompleted > 0);
  assert.ok(final.clients.readResumes > 0);
  assert.equal(final.clients.readResumes, final.clients.readPauses);
  for (const row of [...samples, final]) {
    for (const metrics of [row.server, row.clients]) {
      assert.ok(metrics.rssBytes > 0 && metrics.heapUsedBytes > 0);
      assert.ok(Number.isFinite(metrics.cpuPct) && metrics.cpuPct >= 0);
    }
  }
});

test('CLI rejects requests outside the fixture bounds', () => {
  for (const args of [['--clients', '129'], ['--seconds', '604801'], ['--host', 'example.invalid']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Soak failed/);
  }
});

function hostFixture(t, { publish = true, exitAfter } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-host-soak-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { worker: dir, output: join(dir, 'report.ndjson'), seconds: 1.8, clients: 3, spread: 2, hz: 8,
    'churn-ms': 200, 'sample-ms': 200, 'timeout-ms': 2000, 'startup-ms': 500, 'min-npc-clients': 3 };
  const child = Object.assign(new EventEmitter(), { pid: process.pid, exitCode: null, signalCode: null });
  let starts = 0, stops = 0, seq = 0, update, exit;
  const { x, y, z } = cordonSpawn(0);
  const frame = () => writeFileSync(join(dir, 'population-out.txt'),
    `${++seq}\nn fixture-npc ${x} ${y} ${z} 0 1 s esc_stalker actors/model -\nEND\n`);
  const stop = async () => {
    stops++;
    clearInterval(update);
    clearTimeout(exit);
    if (child.exitCode === null) {
      child.exitCode = 0;
      child.emit('exit', 0, null);
    }
  };
  t.after(() => { clearInterval(update); clearTimeout(exit); });
  const launchWorker = async (requested, config) => {
    assert.equal(requested, dir);
    assert.deepEqual(config, { level: 'l01_escape', persist: false });
    starts++;
    if (publish) {
      frame();
      update = setInterval(frame, 80);
    }
    if (exitAfter !== undefined) exit = setTimeout(() => {
      child.exitCode = 5;
      child.emit('exit', 5, null);
    }, exitAfter);
    return { dir, child, stop };
  };
  return { options, launchWorker, counts: () => [starts, stops],
    report: () => readFileSync(options.output, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('host soak runs both population workloads, records both processes and closes its fake worker', { timeout: 18000 }, async (t) => {
  const fixture = hostFixture(t);
  let cpuMs = 0;
  const phases = await runHostSoak(fixture.options, {
    launchWorker: fixture.launchWorker,
    sampleProcess: async () => ({ cpuMs: cpuMs += 10, workingSetBytes: 100, privateBytes: 90, peakWorkingSetBytes: 150 }),
  });
  assert.deepEqual(fixture.counts(), [1, 1]);
  assert.deepEqual(phases.map(({ scenario }) => scenario), ['hotspot', 'distributed']);
  assert.ok(phases.every(({ npcFrames, reconnects }) => npcFrames > 0 && reconnects > 0));
  const rows = fixture.report();
  assert.equal(rows[0].type, 'host-soak-start');
  assert.equal(rows.at(-1).type, 'host-soak-summary');
  assert.equal(rows.at(-1).ok, true);
  assert.ok(rows.at(-1).workerSamples > 0);
  assert.equal(rows.find(({ type }) => type === 'worker-sample').workingSetBytes, 100);
  const reports = rows.filter(({ type, frame }) => type === 'benchmark' && frame.type === 'summary');
  assert.equal(reports.length, 2);
  assert.ok(reports.every(({ frame }) => frame.server.rssBytes > 0 && frame.driver.rssBytes > 0));
});

test('host soak reports startup stalls and shuts down the worker', { timeout: 6000 }, async (t) => {
  const fixture = hostFixture(t, { publish: false });
  await assert.rejects(runHostSoak(fixture.options, { launchWorker: fixture.launchWorker }), /first native population snapshot/);
  assert.deepEqual(fixture.counts(), [1, 1]);
  assert.equal(fixture.report().at(-1).ok, false);
});

test('unexpected worker exit aborts the benchmark and records a failure summary', { timeout: 9000 }, async (t) => {
  const fixture = hostFixture(t, { exitAfter: 300 });
  await assert.rejects(runHostSoak(fixture.options, { launchWorker: fixture.launchWorker, sampleProcess: async () => null }),
    /Native worker exited unexpectedly \(5\)/);
  assert.deepEqual(fixture.counts(), [1, 1]);
  assert.equal(fixture.report().at(-1).ok, false);
});

test('a benchmark stream failure tears down the worker and preserves its telemetry', { timeout: 9000 }, async (t) => {
  const fixture = hostFixture(t);
  const fake = `console.log(JSON.stringify({type:'start'}));
    console.log(JSON.stringify({type:'sample',clients:{streamFailures:1}}));
    setInterval(()=>{},1000);`;
  const spawnBenchmark = () => spawn(process.execPath, ['-e', fake], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  await assert.rejects(runHostSoak(fixture.options, { launchWorker: fixture.launchWorker, sampleProcess: async () => null,
    spawnBenchmark }), /benchmark reported stream failures/);
  assert.deepEqual(fixture.counts(), [1, 1]);
  const rows = fixture.report();
  assert.ok(rows.some(({ type, frame }) => type === 'benchmark' && frame.clients?.streamFailures === 1));
  assert.equal(rows.at(-1).ok, false);
});

test('a benchmark that stops producing reports trips the phase watchdog', { timeout: 7500 }, async (t) => {
  const fixture = hostFixture(t);
  fixture.options['timeout-ms'] = 500;
  const fake = `console.log(JSON.stringify({type:'start'}));
    console.log(JSON.stringify({type:'sample',clients:{streamFailures:0}}));
    setInterval(()=>{},1000);`;
  const spawnBenchmark = () => spawn(process.execPath, ['-e', fake], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  await assert.rejects(runHostSoak(fixture.options, { launchWorker: fixture.launchWorker, sampleProcess: async () => null,
    spawnBenchmark }), /benchmark stopped reporting progress/);
  assert.deepEqual(fixture.counts(), [1, 1]);
  assert.equal(fixture.report().at(-1).ok, false);
});

test('an existing output is refused before the worker starts', async (t) => {
  const fixture = hostFixture(t);
  writeFileSync(fixture.options.output, 'keep existing contents');
  await assert.rejects(runHostSoak(fixture.options, { launchWorker: fixture.launchWorker }), { code: 'EEXIST' });
  assert.deepEqual(fixture.counts(), [0, 0]);
  assert.equal(readFileSync(fixture.options.output, 'utf8'), 'keep existing contents');
});

test('collects CPU and memory for the synthetic test process on Windows', { skip: process.platform !== 'win32' }, async () => {
  // Hosted Windows runners can spend several seconds on a cold shell.
  const row = await sampleWorkerProcess(process.pid,undefined,15000);
  assert.ok(row.workingSetBytes > 0 && row.privateBytes > 0 && row.cpuMs >= 0);
});
