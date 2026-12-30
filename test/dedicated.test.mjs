import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../dedicated/server.mjs';

const makeDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-dedicated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
test('dedicated config validates values and resolves paths', (t) => {
  const dir = makeDir(t);
  writeFileSync(join(dir, 'server.cfg'), 'name=Example\nenabledModules=housing,missions\n');
  const config = loadConfig(dir);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.accounts, join(dir, 'accounts.json'));
  assert.deepEqual(config.enabled, ['housing', 'missions']);
  for (const bad of [
    'port=0',
    'host=0.0.0.0',
    'tlsCert=cert.pem',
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
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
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
});
