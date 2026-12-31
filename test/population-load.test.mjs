import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { drainForReconnect } from '../harness/population-load.mjs';
import { cordonSpawn } from '../src/world.mjs';

const invoke = promisify(execFile);
const cli = fileURLToPath(new URL('../harness/population-load.mjs', import.meta.url));
const origin = cordonSpawn(0);

function populate(seq, x = origin.x) {
  return `${seq}\nn fixture-npc ${x} ${origin.y} ${origin.z} 0 1 s esc_stalker actors/model -\nEND\n`;
}

function run(...args) {
  return invoke(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 18000 });
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-population-load-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'population-out.txt');
  writeFileSync(file, populate(1));
  return { dir, file };
}

function report(stdout) {
  const rows = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].type, 'start');
  assert.equal(rows.at(-1).type, 'summary');
  return { start: rows[0], samples: rows.slice(1, -1), summary: rows.at(-1) };
}

test('hotspot clients receive host NPC scene frames without writing to the live mailbox', { timeout: 20000 }, async (t) => {
  const { dir, file } = fixture(t);
  const commands = join(dir, 'commands.txt'), results = join(dir, 'results.txt');
  writeFileSync(commands, 'existing commands\n');
  writeFileSync(results, 'existing results\n');
  const contents = [file, commands, results].map((path) => [readFileSync(path, 'utf8'), statSync(path).mtimeMs]);
  const { stdout } = await run('--mailbox', dir, '--clients', '4', '--seconds', '0.8', '--hz', '8',
    '--sample-ms', '150', '--min-npc-clients', '4');
  const { start, samples, summary } = report(stdout);
  assert.equal(start.mode, 'live');
  assert.ok(samples.length > 0 && samples.every((row) => row.type === 'sample'));
  assert.equal(summary.ok, true);
  assert.equal(summary.server.online, 4);
  assert.equal(summary.server.rejected, 0);
  assert.equal(summary.server.sourceStaleEvents, 0);
  assert.equal(summary.clients.clientsWithNpcs, 4);
  assert.ok(summary.server.rssBytes > 0 && summary.driver.heapUsedBytes > 0);
  assert.ok(Number.isFinite(summary.server.cpuPct) && Number.isFinite(summary.driver.cpuPct));
  for (const client of summary.perClient) {
    assert.ok(client.sceneFrames > 0 && client.sceneBytes > 0 && client.txBytes > 0 && client.rxBytes > 0);
    assert.equal(client.npcFrames, client.sceneFrames);
    assert.equal(client.peakNpcRows, 1);
    assert.equal(client.streamFailures, 0);
    assert.ok(client.rtt.p95MsUpper >= 0 && client.peakReadBufferBytes > 0);
    assert.ok(client.receiveCpuUserUs >= 0 && client.receiveCpuSystemUs >= 0);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['commands.txt', 'population-out.txt', 'results.txt']);
  assert.deepEqual([file, commands, results].map((path) => [readFileSync(path, 'utf8'), statSync(path).mtimeMs]), contents);
});

test('a captured host frame drives the distributed workload and reconnect churn', { timeout: 20000 }, async (t) => {
  const { dir, file } = fixture(t);
  const { stdout } = await run('--snapshot', file, '--clients', '3', '--seconds', '1.2', '--scenario', 'distributed',
    '--spread', '2', '--hz', '8', '--churn-ms', '225', '--sample-ms', '200', '--min-npc-clients', '3');
  const { start, summary } = report(stdout);
  assert.equal(start.mode, 'snapshot');
  assert.equal(summary.ok, true);
  assert.equal(summary.server.online, 3);
  assert.ok(summary.server.moves > 0);
  assert.ok(summary.clients.reconnects > 0);
  assert.equal(summary.clients.gracefulCloses, summary.clients.reconnects);
  assert.equal(summary.server.rejected, 0);
  assert.equal(summary.clients.clientsWithNpcs, 3);
  assert.equal(summary.clients.sceneFrames, summary.clients.sceneRequests);
  assert.equal(new Set(summary.perClient.map(({ position }) => `${position.x},${position.z}`)).size, 3);
  assert.deepEqual(readdirSync(dir), ['population-out.txt']);
  assert.equal(readFileSync(file, 'utf8'), populate(1));
});

async function socketPair(t) {
  const server = net.createServer({ allowHalfOpen: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const accept = once(server, 'connection');
  const client = net.connect(server.address().port, '127.0.0.1');
  const [peer] = await accept;
  t.after(() => { client.destroy(); peer.destroy(); server.close(); });
  client.resume();
  peer.resume();
  return { client, peer };
}

test('churn waits for server session removal even after a clean TCP close', { timeout: 5000 }, async (t) => {
  const { client, peer } = await socketPair(t);
  const audit = Promise.withResolvers();
  const peerEof = once(peer, 'end');
  const closed = once(client, 'close');
  let online = true, rejoined = false;
  const drained = drainForReconnect(client, () => audit.promise, AbortSignal.timeout(3000)).then(() => {
    assert.equal(online, false, 'a replacement join would receive ALREADY_ONLINE');
    rejoined = true;
  });
  await peerEof;
  assert.equal(client.writableEnded, true);
  assert.equal(client.readableEnded, false);
  peer.end();
  await closed;
  await sleep(175);
  assert.equal(rejoined, false);
  online = false;
  audit.resolve();
  await drained;
  assert.equal(rejoined, true);
});

test('a server departure acknowledgement cannot make abrupt socket destruction a graceful close', { timeout: 5000 }, async (t) => {
  const { client, peer } = await socketPair(t);
  const peerEof = once(peer, 'end');
  const rejected = assert.rejects(drainForReconnect(client, () => Promise.resolve(), AbortSignal.timeout(3000)),
    /without a clean peer EOF/);
  await peerEof;
  client.destroy();
  await rejected;
});

test('an NPC-free workload fails with a usable summary instead of reporting success', { timeout: 10000 }, async (t) => {
  const { file } = fixture(t);
  writeFileSync(file, populate(1, 5000));
  await assert.rejects(run('--snapshot', file, '--clients', '1', '--seconds', '0.5'), (error) => {
    assert.equal(error.code, 1);
    const { summary } = report(error.stdout);
    assert.equal(summary.ok, false);
    assert.equal(summary.clients.clientsWithNpcs, 0);
    assert.ok(summary.clients.sceneFrames > 0);
    assert.match(summary.error, /clients received NPC rows/);
    return true;
  });
});
