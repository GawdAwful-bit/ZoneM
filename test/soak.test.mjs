import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDeadline } from '../harness/soak.mjs';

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
