import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { adminCommand, startAdmin } from '../dedicated/admin.mjs';
import { startServer } from '../src/server.mjs';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../dedicated/admin.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-admin-'));
  const control = join(root, '.admin');
  const bans = join(root, 'bans.txt');
  const controllers = [];
  t.after(() => {
    for (const controller of controllers.reverse()) controller.close();
    rmSync(root, { recursive: true, force: true });
  });
  const start = (options) => {
    const controller = startAdmin(root, { bannedFile: bans, ...options });
    controllers.push(controller);
    return controller;
  };
  const audit = () => readFileSync(join(control, 'audit.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const endpoint = () => JSON.parse(readFileSync(join(control, 'endpoint.json'), 'utf8'));
  const request = (overrides) => ({
    requestId: randomUUID(), epoch: endpoint().epoch, createdAt: Date.now(), action: 'ban', id: 'guest', ...overrides,
  });
  const queue = join(control, 'request.json');
  const submit = (data) => writeFileSync(queue, data, { flag: 'wx' });
  return { root, control, bans, start, audit, endpoint, request, queue, submit };
}

test('local CLI updates the configured ban list and preserves existing data and audit history', async (t) => {
  const f = fixture(t);
  const original = '\uFEFF# current moderation\r\nexisting\r\n\r\n';
  const backup = join(f.root, 'world-backup.sqlite');
  writeFileSync(backup, 'backup fixture');
  writeFileSync(f.bans, original);
  const controller = f.start();

  const status = await execute(process.execPath, [cli, '--directory', f.root, 'status']);
  assert.equal(JSON.parse(status.stdout).state, 'ready');
  const added = await execute(process.execPath, [cli, '--directory', f.root, 'ban', 'guest-1']);
  assert.equal(JSON.parse(added.stdout).code, 'changed');
  assert.equal(readFileSync(f.bans, 'utf8'), original + 'guest-1\r\n');
  assert.equal((await adminCommand(f.root, 'ban', 'guest-1')).code, 'unchanged');
  assert.equal((await adminCommand(f.root, 'unban', 'guest-1')).code, 'changed');
  assert.equal(readFileSync(f.bans, 'utf8'), original);
  assert.equal(readFileSync(backup, 'utf8'), 'backup fixture');

  controller.close();
  f.start();
  const events = f.audit();
  assert.deepEqual(events.map(({ outcome }) => outcome), ['accepted', 'completed', 'accepted', 'completed', 'accepted', 'completed']);
  assert.deepEqual(events.map(({ action }) => action), ['ban', 'ban', 'ban', 'ban', 'unban', 'unban']);
  for (const { at, id, requestId } of events) {
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.equal(id, 'guest-1');
    assert.ok(requestId);
  }
});

test('restart drains through one lifecycle callback and a newer endpoint stays ready', async (t) => {
  const f = fixture(t);
  const actions = [];
  let drained, controller, replacement;
  const completed = new Promise((resolve) => { drained = resolve; });
  controller = f.start({
    async onLifecycle(action) {
      actions.push(action);
      assert.equal(f.endpoint().state, 'restarting');
      await completed;
      controller.close();
      replacement = f.start({ async onLifecycle(next) { actions.push(next); } });
    },
  });
  const restart = f.request({ action: 'restart', id: undefined });
  f.submit(JSON.stringify(restart));
  const operation = controller.poll();
  assert.equal(f.endpoint().state, 'restarting');
  assert.deepEqual(actions, ['restart']);
  assert.equal(await controller.poll(), false);
  drained();
  assert.equal(await operation, true);
  assert.equal(f.endpoint().state, 'ready');
  assert.notEqual(f.endpoint().epoch, restart.epoch);

  f.submit(JSON.stringify(restart));
  assert.equal(await replacement.poll(), false);
  assert.deepEqual(actions, ['restart']);
  const stop = f.request({ action: 'stop', id: undefined });
  f.submit(JSON.stringify(stop));
  assert.equal(await replacement.poll(), true);
  assert.equal(f.endpoint().state, 'stopped');
  assert.deepEqual(actions, ['restart', 'stop']);
  assert.deepEqual(f.audit().filter(({ outcome }) => outcome === 'completed').map(({ action }) => action), ['restart', 'stop']);
});

test('abusive or stale commands cannot execute, replay or add payload text to the audit', async (t) => {
  const f = fixture(t);
  writeFileSync(f.bans, 'existing\n');
  let calls = 0;
  const controller = f.start({ async onLifecycle() { calls++; } });
  const privateText = 'fixture-private-text';
  for (const payload of [
    '{',
    'x'.repeat(1025),
    '[]',
    JSON.stringify(f.request({ action: 'exec', id: undefined })),
    JSON.stringify(f.request({ action: 'restart', id: '../guest' })),
    JSON.stringify(f.request({ id: 'bad\n' + privateText })),
    JSON.stringify(f.request({ log: privateText })),
    JSON.stringify(f.request({ epoch: randomUUID() })),
    JSON.stringify(f.request({ createdAt: Date.now() - 31_000 })),
    JSON.stringify(f.request({ createdAt: Date.now() + 10_000 })),
  ]) {
    f.submit(payload);
    assert.equal(await controller.poll(), false);
  }
  assert.equal(calls, 0);
  assert.equal(readFileSync(f.bans, 'utf8'), 'existing\n');
  assert.equal(f.audit().length, 1);
  assert.doesNotMatch(readFileSync(join(f.control, 'audit.ndjson'), 'utf8'), /fixture-private-text/);

  const valid = f.request();
  f.submit(JSON.stringify(valid));
  assert.equal(await controller.poll(), true);
  f.submit(JSON.stringify(valid));
  assert.equal(await controller.poll(), false);
  assert.equal(f.audit().filter(({ requestId }) => requestId === valid.requestId).length, 2);
  assert.equal(readFileSync(f.bans, 'utf8'), 'existing\nguest\n');
});

test('a hard-linked request or audit and a protected ban path fail closed', async (t) => {
  const f = fixture(t);
  const protectedFile = join(f.root, 'secret.txt');
  writeFileSync(protectedFile, 'private\n');
  const controller = f.start({ bannedFile: protectedFile, protectedPaths: [protectedFile] });
  const outsideRequest = join(f.root, 'outside.json');
  writeFileSync(outsideRequest, JSON.stringify(f.request()));
  linkSync(outsideRequest, f.queue);
  assert.equal(await controller.poll(), false);
  assert.ok(existsSync(outsideRequest));
  assert.equal((await adminCommand(f.root, 'ban', 'guest')).code, 'protected-path');

  const audit = join(f.control, 'audit.ndjson');
  rmSync(audit);
  linkSync(protectedFile, audit);
  assert.equal((await adminCommand(f.root, 'restart')).code, 'audit-unavailable');
  assert.equal(readFileSync(protectedFile, 'utf8'), 'private\n');

  mkdirSync(f.queue);
  writeFileSync(join(f.queue, 'keep'), 'sentinel');
  assert.equal(await controller.poll(), false);
  assert.equal(readFileSync(join(f.queue, 'keep'), 'utf8'), 'sentinel');
});

test('POSIX requires an owner-only control directory', { skip: process.platform === 'win32' }, (t) => {
  const f = fixture(t);
  mkdirSync(f.control, { mode: 0o700 });
  chmodSync(f.control, 0o777);
  assert.throws(() => f.start(), /owner-only/);
});

test('the audit capacity limit denies mutations, and lifecycle failures leave controls ready', async (t) => {
  const f = fixture(t);
  const diagnostics = [];
  writeFileSync(f.bans, 'existing\n');
  const controller = f.start({
    async onLifecycle() { throw Error('fixture private shutdown details'); },
    onError(code) { diagnostics.push(code); },
  });
  f.submit(JSON.stringify(f.request({ action: 'restart', id: undefined })));
  assert.equal(await controller.poll(), false);
  assert.equal(f.endpoint().state, 'ready');
  assert.equal(f.audit().at(-1).code, 'lifecycle-failed');
  assert.doesNotMatch(readFileSync(join(f.control, 'audit.ndjson'), 'utf8'), /private shutdown details/);

  truncateSync(join(f.control, 'audit.ndjson'), 16 * 1024 * 1024);
  assert.equal((await adminCommand(f.root, 'ban', 'guest')).code, 'audit-unavailable');
  assert.equal(readFileSync(f.bans, 'utf8'), 'existing\n');
  assert.deepEqual(diagnostics, ['lifecycle-failed', 'audit-unavailable']);
});

test('a player authenticated on the game listener cannot submit an admin command', { timeout: 5000 }, async (t) => {
  const f = fixture(t);
  let stopped = false;
  f.start({ async onLifecycle() { stopped = true; } });
  const token = 'a'.repeat(64);
  const server = await startServer({ port: 0, accounts: { player: token } });
  const client = createConnection({ host: '127.0.0.1', port: server.port, signal: t.signal });
  const replies = createInterface({ input: client })[Symbol.asyncIterator]();
  const send = (value) => client.write(JSON.stringify(value) + '\n');
  try {
    await once(client, 'connect');
    send({ type: 'join', v: 1, id: 'player', token, level: 'l01_escape', x: 0, y: 0, z: 0 });
    assert.equal(JSON.parse((await replies.next()).value).type, 'welcome');
    send({ type: 'admin', v: 1, action: 'restart', ...f.request({ action: 'restart', id: undefined }) });
    while (true) {
      const line = await replies.next();
      assert.ok(!line.done);
      const reply = JSON.parse(line.value);
      if (reply.type === 'error') {
        assert.equal(reply.code, 'BAD_TYPE');
        break;
      }
    }
    assert.equal(stopped, false);
    assert.equal(existsSync(f.queue), false);
    assert.equal(existsSync(join(f.control, 'audit.ndjson')), false);
  } finally {
    client.destroy();
    await server.close();
  }
});

function makeRole(root, role) {
  const path = join(root, '.admin-roles', role);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (role === 'moderator') mkdirSync(join(path, 'inbox'), { mode: 0o700 });
  return path;
}

test('delegated observers and moderators get only their own local actions and receipts', { timeout: 7000 }, async (t) => {
  const f = fixture(t);
  const observer = makeRole(f.root, 'observer');
  const moderator = makeRole(f.root, 'moderator');
  const inbox = join(moderator, 'inbox', 'request.json');
  const audit = join(f.control, 'moderation.ndjson');
  const lifecycle = [];
  f.start({ async onLifecycle(action) { lifecycle.push(action); } });
  const status = await execute(process.execPath, [cli, '--role', 'observer', '--directory', f.root, 'status']);
  assert.equal(JSON.parse(status.stdout).state, 'ready');
  const moderatorStatus = await adminCommand(f.root, 'status', undefined, { role: 'moderator' });
  assert.equal(moderatorStatus.state, 'ready');
  await assert.rejects(adminCommand(f.root, 'ban', 'guest', { role: 'observer' }), /cannot run/);
  await assert.rejects(adminCommand(f.root, 'restart', undefined, { role: 'moderator' }), /cannot run/);
  await assert.rejects(adminCommand(f.root, 'status', undefined, { role: '../owner' }), /Unknown admin role/);
  assert.deepEqual(lifecycle, []);
  assert.equal(existsSync(join(observer, 'receipts.json')), false);

  // Bypass CLI argument validation and forge a lifecycle request in the
  // moderator inbox. The actual channel, not a claimed role, governs authority.
  writeFileSync(inbox, JSON.stringify(f.request({ action: 'restart', id: undefined, role: 'owner' })), { flag: 'wx' });
  for (let attempt = 0; existsSync(inbox) && attempt < 50; attempt++) {
    await delay(25, undefined, { signal: t.signal });
  }
  assert.equal(existsSync(inbox), false);
  assert.deepEqual(lifecycle, []);

  const result = await execute(process.execPath, [cli, '--directory', f.root, '--role', 'moderator', 'ban', 'guest']);
  const banned = JSON.parse(result.stdout);
  assert.equal(banned.code, 'changed');
  assert.equal(readFileSync(f.bans, 'utf8'), 'guest\n');
  assert.equal(existsSync(join(f.control, 'receipts.json')), false);
  assert.equal(existsSync(join(f.control, 'audit.ndjson')), false);
  assert.equal(JSON.parse(readFileSync(join(moderator, 'receipts.json'), 'utf8'))[0].requestId, banned.requestId);
  assert.equal((await adminCommand(f.root, 'unban', 'guest', { role: 'moderator' })).code, 'changed');
  assert.equal(readFileSync(f.bans, 'utf8'), '');

  // Even a syntactically valid lifecycle request with no fake role is denied
  // when it came through moderation. A valid owner lifecycle remains available.
  writeFileSync(inbox, JSON.stringify(f.request({ action: 'stop', id: undefined })), { flag: 'wx' });
  for (let attempt = 0; existsSync(inbox) && attempt < 50; attempt++) {
    await delay(25, undefined, { signal: t.signal });
  }
  assert.equal(existsSync(inbox), false);
  assert.deepEqual(lifecycle, []);
  const events = readFileSync(audit, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.every(({ role }) => role === 'moderator'));
  assert.deepEqual(events.filter(({ outcome }) => outcome === 'completed').map(({ action }) => action), ['ban', 'unban']);
  assert.equal(events.some(({ action }) => action === 'invalid'), true);
  assert.equal((await adminCommand(f.root, 'restart')).outcome, 'accepted');
  assert.deepEqual(lifecycle, ['restart']);
  assert.equal((await adminCommand(f.root, 'status', undefined, { role: 'observer' })).state, 'stopped');
});

test('delegated roles require provisioned channels and cannot disable the owner CLI', async (t) => {
  const f = fixture(t);
  const controller = f.start();
  assert.equal(existsSync(join(f.root, '.admin-roles')), false);
  await assert.rejects(adminCommand(f.root, 'status', undefined, { role: 'observer' }), /has not been configured/);
  await assert.rejects(adminCommand(f.root, 'ban', 'guest', { role: 'moderator' }), /has not been configured/);
  assert.equal((await adminCommand(f.root, 'status')).state, 'ready');
  controller.close();
});

test('a full moderation audit fails closed without blocking the owner audit or lifecycle', { timeout: 5000 }, async (t) => {
  const f = fixture(t);
  makeRole(f.root, 'moderator');
  const lifecycle = [];
  f.start({ async onLifecycle(action) { lifecycle.push(action); } });
  const audit = join(f.control, 'moderation.ndjson');
  writeFileSync(audit, '');
  truncateSync(audit, 16 * 1024 * 1024);
  const ban = await adminCommand(f.root, 'ban', 'guest', { role: 'moderator' });
  assert.equal(ban.code, 'audit-unavailable');
  assert.equal(existsSync(f.bans), false);
  assert.equal((await adminCommand(f.root, 'stop')).outcome, 'accepted');
  assert.deepEqual(lifecycle, ['stop']);
  assert.deepEqual(f.audit().map(({ action, outcome }) => [action, outcome]), [['stop', 'accepted'], ['stop', 'completed']]);
});

test('POSIX rejects a writable delegated response directory', { skip: process.platform === 'win32' }, async (t) => {
  const f = fixture(t);
  const moderator = makeRole(f.root, 'moderator');
  chmodSync(moderator, 0o770);
  const diagnostics = [];
  f.start({ onError(code) { diagnostics.push(code); } });
  assert.deepEqual(diagnostics, ['roles-unavailable']);
  assert.equal(existsSync(join(moderator, 'endpoint.json')), false);
  assert.equal((await adminCommand(f.root, 'status')).state, 'ready');
});

test('receipt replacement between lookup and open retries the read without resubmitting', async t=>{
  const {default:fs}=await import('node:fs');
  const {syncBuiltinESMExports}=await import('node:module');
  const f=fixture(t);
  f.start();
  const receipts=join(f.control,'receipts.json');
  writeFileSync(receipts,'[]\n');
  let swaps=0;
  const open=fs.openSync;
  const intercepted=t.mock.method(fs,'openSync',function(file,...args) {
    if(file===receipts && !swaps){
      swaps++;
      const tmp=join(f.control,'replacement.tmp');
      writeFileSync(tmp,'[]\n');
      fs.renameSync(tmp,receipts);
    }
    return open.call(this,file,...args);
  });
  syncBuiltinESMExports();
  try {
    const answer=await adminCommand(f.root,'ban','guest');
    assert.equal(answer.code,'changed');
    assert.equal(swaps,1);
    assert.equal(f.audit().filter(e=>e.outcome==='accepted').length,1);
  } finally {
    intercepted.mock.restore();
    syncBuiltinESMExports();
  }
});
