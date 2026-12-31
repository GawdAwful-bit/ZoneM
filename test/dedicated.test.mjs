import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { loadConfig, run } from '../dedicated/server.mjs';
import { PLAYTEST } from '../src/world.mjs';

const makeDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-dedicated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function availablePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function connect(t, port, id, token, type = 'join') {
  const socket = net.connect({ port, host: '127.0.0.1', signal: t.signal });
  const closed = new Promise((resolve) => socket.once('close', resolve));
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  await once(socket, 'connect');
  const send = (frame) => socket.write(JSON.stringify(frame) + '\n');
  send({ type, v: 1, build: PLAYTEST, id, token, level: 'l01_escape', x: 0, y: 0, z: 0 });
  async function next() {
    while (true) {
      const line = await lines.next();
      assert.ok(!line.done, 'Connection closed without a response');
      const frame = JSON.parse(line.value);
      if (['welcome', 'ready', 'error', 'pong'].includes(frame.type)) return frame;
    }
  }
  return { socket, closed, send, next };
}

test('dedicated config validates values and resolves paths', (t) => {
  const dir = makeDir(t);
  writeFileSync(join(dir, 'server.cfg'), 'name=Example\nenabledModules=housing,missions\n');
  const config = loadConfig(dir);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.public, false);
  assert.equal(config.allowProfiles, false);
  assert.equal(config.accounts, join(dir, 'accounts.json'));
  assert.equal(config.bannedFile, join(dir, 'bans.txt'));
  assert.equal(config.tickRate, 20);
  assert.equal(config.visibilityRadius, 150);
  assert.equal(config.maxVisible, 47);
  assert.equal(config.persistCharacters, true);
  assert.equal(config.operatorReports, false);
  assert.deepEqual(config.enabled, ['housing', 'missions']);
  writeFileSync(
    join(dir, 'server.cfg'),
    'tickRate=30\nvisibilityRadius=500\nmaxVisible=1\npersistCharacters=false\nbannedFile=\n',
  );
  const tuned = loadConfig(dir);
  assert.equal(tuned.tickRate, 30);
  assert.equal(tuned.visibilityRadius, 500);
  assert.equal(tuned.maxVisible, 1);
  assert.equal(tuned.persistCharacters, false);
  assert.equal(tuned.bannedFile, '');
  for (const bad of [
    'port=0',
    'host=0.0.0.0',
    'tlsCert=cert.pem',
    'tickRate=9',
    'tickRate=31',
    'tickRate=20.5',
    'visibilityRadius=19',
    'visibilityRadius=501',
    'maxVisible=0',
    'maxVisible=48',
    'persistCharacters=yes',
    'operatorReports=yes',
    'enabledModules=trade',
    'x=y',
    'port=3\nport=4',
  ]) {
    writeFileSync(join(dir, 'server.cfg'), bad);
    assert.throws(() => loadConfig(dir));
  }
});

test('dedicated server starts from another cwd and stops cleanly', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\n`);
  const module = pathToFileURL(join(process.cwd(), 'dedicated/server.mjs')).href;
  const script = `import { run } from ${JSON.stringify(module)}; const app = await run(${JSON.stringify(dir)}); process.send('ready'); process.on('message', async () => { await app.stop(); process.exit(0); });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: tmpdir(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const [message] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(() => {
      throw Error(stderr);
    }),
  ]);
  assert.equal(message, 'ready');
  const accounts = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'));
  const invite = JSON.parse(readFileSync(join(dir, 'invites/player-stalker.json'), 'utf8'));
  assert.match(accounts.stalker, /^[a-f0-9]{64}$/);
  assert.equal(invite.token, accounts.stalker);
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.destroy();
  child.send('stop');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, stderr);
  assert.match(readFileSync(join(dir, 'logs/server.log'), 'utf8'), /Server stopped/);
  assert.equal(existsSync(join(dir, 'health.json')), false);
});

test('dedicated bans reject login and disconnect active players after reload', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const accounts = { blocked: 'a'.repeat(64), guest: 'b'.repeat(64) };
  const bans = join(dir, 'moderation.txt');
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\nbannedFile=moderation.txt\ntickRate=30\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify(accounts));
  writeFileSync(bans, '\uFEFF# Existing bans\r\n\r\n blocked \r\n');
  const app = await run(dir);
  const healthPath = join(dir, 'health.json');
  try {
    const health = JSON.parse(readFileSync(healthPath, 'utf8'));
    assert.equal(health.status, 'running');
    assert.equal(health.online, 0);
    assert.equal(health.tickRate, 30);

    const blocked = await connect(t, port, 'blocked', accounts.blocked, 'check');
    assert.deepEqual(await blocked.next(), { type: 'error', code: 'BANNED' });
    await blocked.closed;

    const guest = await connect(t, port, 'guest', accounts.guest);
    const welcome = await guest.next();
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.hz, 30);

    const replacement = join(dir, 'moderation.next');
    writeFileSync(replacement, 'blocked\nguest\n');
    renameSync(replacement, bans);
    assert.deepEqual(await guest.next(), { type: 'error', code: 'BANNED' });
    await guest.closed;

    const retry = await connect(t, port, 'guest', accounts.guest);
    assert.deepEqual(await retry.next(), { type: 'error', code: 'BANNED' });
    await retry.closed;
  } finally {
    await app.stop();
  }
  const health = readFileSync(healthPath, 'utf8');
  const stopped = JSON.parse(health);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.online, 0);
  assert.equal(stopped.peakPlayers, 1);
  assert.equal(stopped.saveErrors, 0);
  const log = readFileSync(join(dir, 'logs/server.log'), 'utf8');
  assert.match(log, /Audit ban id=blocked/);
  assert.match(log, /Audit join id=guest/);
  assert.match(log, /Audit ban id=guest/);
  assert.match(log, /Audit leave id=guest/);
  for (const [id, token] of Object.entries(accounts)) {
    assert.ok(!log.includes(token));
    assert.ok(!health.includes(token));
    assert.ok(!health.includes(id));
  }
});

test('operator reports count persistence errors without exposing database details', { timeout: 10000 }, async (t) => {
  const dir = makeDir(t);
  const port = await availablePort();
  const token = 'c'.repeat(64);
  writeFileSync(join(dir, 'server.cfg'), `port=${port}\noperatorReports=true\n`);
  writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ guest: token }));
  const app = await run(dir);
  try {
    const guest = await connect(t, port, 'guest', token);
    const { type, spawn } = await guest.next();
    assert.equal(type, 'welcome');

    const db = new DatabaseSync(join(dir, 'data/world.sqlite'));
    try {
      db.exec(`CREATE TRIGGER reject_save BEFORE UPDATE ON characters
        BEGIN SELECT RAISE(ABORT, 'private save detail'); END;`);
    } finally {
      db.close();
    }
    guest.send({ ...spawn, type: 'move', seq: 1, x: spawn.x + 0.1 });
    guest.send({ type: 'ping' });
    assert.equal((await guest.next()).type, 'pong');
    assert.equal(app.server.stats().moves, 1);
    guest.socket.end();
    await guest.closed;
    while (app.server.stats().online) await delay(10, undefined, { signal: t.signal });
  } finally {
    await app.stop();
  }
  const health = readFileSync(join(dir, 'health.json'), 'utf8');
  assert.ok(JSON.parse(health).saveErrors >= 1);
  const log = readFileSync(join(dir, 'logs/server.log'), 'utf8');
  assert.match(log, /Audit save-error id=guest/);
  assert.doesNotMatch(log + health, /private save detail/);
});
