import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PLAYTEST } from '../src/world.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const host = '127.0.0.1';
const token = 'a'.repeat(64);

async function localPort() {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => {
    if (error) reject(error);
    else resolve();
  }));
  return port;
}

function stage(root) {
  // The real entry point loads server.cfg relative to itself. Copy it unchanged
  // and preserve the repository layout so the child never opens a live config.
  for (const name of ['src', 'modules']) {
    cpSync(join(repository, name), join(root, name), { recursive: true });
  }
  const directory = join(root, 'dedicated');
  mkdirSync(directory);
  mkdirSync(join(root, 'master'));
  copyFileSync(join(repository, 'master', 'official.json'), join(root, 'master', 'official.json'));
  for (const file of ['server.mjs', 'admin.mjs', 'receipt-runtime.mjs']) {
    copyFileSync(join(repository, 'dedicated', file), join(directory, file));
  }
  return directory;
}

function readJsonIfPresent(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function check(port, signal) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  const socket = createConnection({ host, port, signal });
  const lines = createInterface({ input: socket });
  const reply = once(lines, 'line', { signal });
  socket.once('connect', () => {
    const request = { type: 'check', v: 1, build: PLAYTEST, id: 'guest', token };
    socket.write(JSON.stringify(request) + '\n');
  });
  try {
    const [line] = await reply;
    return JSON.parse(line);
  } finally {
    lines.close();
    socket.destroy();
  }
}

test('dedicated executable accepts local admin commands and gracefully restarts in the same process', { timeout: 30000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem cli admin-'));
  let child, childClosed;
  t.after(async () => {
    try {
      if (child && child.exitCode === null && child.signalCode === null) child.kill();
      await childClosed;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  const directory = stage(root);
  const port = await localPort();
  const control = join(directory, '.admin');
  const endpointPath = join(control, 'endpoint.json');
  const bans = join(directory, 'moderation.txt');
  const originalBans = '# Existing moderation\nblocked-before-test\n';
  const accounts = JSON.stringify({ guest: token }) + '\n';
  writeFileSync(join(directory, 'server.cfg'), [
    `host=${host}`, `port=${port}`, 'localAdmin=true', 'operatorReports=true', 'bannedFile=moderation.txt', '',
  ].join('\n'));
  writeFileSync(join(directory, 'accounts.json'), accounts);
  writeFileSync(bans, originalBans);

  child = spawn(process.execPath, [join(directory, 'server.mjs')], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  childClosed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  let output = '';
  const capture = (chunk) => { output = (output + chunk).slice(-6000); };
  child.stdout.setEncoding('utf8').on('data', capture);
  child.stderr.setEncoding('utf8').on('data', capture);
  child.on('error', (error) => capture(error.message));

  async function waitFor(description, read, limit = 4000) {
    const deadline = performance.now() + limit;
    do {
      assert.equal(child.exitCode, null, `Server exited while waiting for ${description}.\n${output}`);
      assert.equal(child.signalCode, null, `Server was killed while waiting for ${description}.\n${output}`);
      const result = await read();
      if (result) return result;
      await delay(45, undefined, { signal: t.signal });
    } while (performance.now() < deadline);
    assert.fail(`Timed out waiting for ${description}.\n${output}`);
  }

  async function admin(...args) {
    const { stdout } = await execute(process.execPath, [join(directory, 'admin.mjs'), '--directory', directory, ...args], {
      cwd: root, timeout: 8000, signal: t.signal, windowsHide: true,
    });
    return JSON.parse(stdout);
  }

  const initial = await waitFor('a ready admin endpoint', () => {
    const endpoint = readJsonIfPresent(endpointPath);
    if (endpoint?.state === 'ready') return endpoint;
  });
  assert.equal(initial.pid, child.pid);
  assert.equal((await admin('status')).state, 'ready');
  assert.equal((await check(port, t.signal)).type, 'ready');

  const ban = await admin('ban', 'guest');
  assert.equal(ban.code, 'changed');
  assert.equal(readFileSync(bans, 'utf8'), originalBans + 'guest\n');
  await waitFor('the live ban', async () => (await check(port, t.signal)).code === 'BANNED');

  const unban = await admin('unban', 'guest');
  assert.equal(unban.code, 'changed');
  assert.equal(readFileSync(bans, 'utf8'), originalBans);
  await waitFor('admission after the live unban', async () => (await check(port, t.signal)).type === 'ready');

  const restart = await admin('restart');
  assert.equal(restart.outcome, 'accepted');
  const restarted = await waitFor('a fresh ready epoch after restart', () => {
    const endpoint = readJsonIfPresent(endpointPath);
    if (endpoint?.state === 'ready' && endpoint.epoch !== initial.epoch) return endpoint;
  });
  assert.equal(restarted.pid, child.pid);
  assert.equal((await admin('status')).state, 'ready');
  assert.equal((await check(port, t.signal)).type, 'ready');
  assert.equal(readFileSync(join(directory, 'accounts.json'), 'utf8'), accounts);
  assert.equal(readFileSync(bans, 'utf8'), originalBans);

  const stop = await admin('stop');
  assert.equal(stop.outcome, 'accepted');
  const exit = await Promise.race([
    childClosed,
    delay(4000, undefined, { signal: t.signal, ref: false }).then(() => assert.fail(`Server did not exit after stop.\n${output}`)),
  ]);
  assert.deepEqual(exit, { code: 0, signal: null }, output);
  assert.equal((await admin('status')).state, 'stopped');
  await assert.rejects(admin('restart'), /The admin endpoint is not ready/);
  assert.deepEqual(readJsonIfPresent(endpointPath), { ...restarted, state: 'stopped' });
  assert.equal(readJsonIfPresent(join(directory, 'health.json')).status, 'stopped');
  await assert.rejects(check(port, t.signal), { code: 'ECONNREFUSED' });
  assert.deepEqual(readdirSync(control).sort(), ['audit.ndjson', 'endpoint.json', 'receipts.json']);

  const audit = readFileSync(join(control, 'audit.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  for (const [action, reply] of [['ban', ban], ['unban', unban], ['restart', restart], ['stop', stop]]) {
    const entries = audit.filter(({ requestId }) => requestId === reply.requestId);
    assert.deepEqual(entries.map((event) => [event.action, event.outcome]), [[action, 'accepted'], [action, 'completed']]);
  }
});
