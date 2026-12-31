import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdmin } from '../dedicated/admin.mjs';
import { startOwnerUi } from '../dedicated/owner-ui.mjs';

async function until(probe, timeout = 5500) {
  const deadline = Date.now() + timeout;
  do {
    const result = probe();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for owner UI state.');
}

function fixture(t) {
  // Windows runners can expose TEMP via an 8.3 alias. Configure the fixture
  // with its real directory just like the owner's long-form game path.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'zonem-owner-ui-')));
  const server = join(root, 'server');
  const game = join(root, 'Test Game');
  const files = join(game, 'appdata', 'zonem');
  const statePath = join(files, 'ui-state.txt');
  const commandPath = join(files, 'ui-command.txt');
  const readyPath = join(files, 'ui-ready.txt');
  mkdirSync(server, { mode: 0o700 });
  mkdirSync(files, { recursive: true });
  const calls = [];
  const ready = { id: 'alpha', name: 'Alpha\nName', god: false, noclip: true, supported: true, result: '' };
  const offline = { ...ready, id: 'bravo', name: 'Bravo', supported: false };
  const admin = startAdmin(server, {
    getPlayers: () => [ready, offline],
    onPlaytest(request) { calls.push(request); return request.action !== 'noclip'; },
  });
  const config = `# Temporary fixture\ngameFolder=${game}\nhotkey=F18\n`;
  writeFileSync(join(server, 'AdminOverlay.cfg'), config);
  writeFileSync(join(server, 'admin-items.json'), JSON.stringify({
    medkit: 'Medical\nKit', 'ammo_5.45x39_ap': '5.45×39 AP rounds', 'bad;name': 'Invalid', long_label: 'a' + '界'.repeat(40),
  }));
  let token = randomBytes(16).toString('hex');
  const heartbeat = () => writeFileSync(readyPath, token + '\n');
  heartbeat();
  writeFileSync(join(files, 'replica.txt'), 'client');
  writeFileSync(join(files, 'link.txt'), 'online');
  const statuses = [];
  let helper;
  t.after(() => {
    helper?.close();
    admin.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    server, game, files, readyPath, statePath, commandPath, calls, statuses, heartbeat, admin,
    start() { helper = startOwnerUi(server, (status) => statuses.push(status)); },
    close() { helper.close(); },
    rotate() { token = randomBytes(16).toString('hex'); heartbeat(); return token; },
    get token() { return token; },
    send(seq, command, session = token) { writeFileSync(commandPath, `ZMUI1 ${session} ${seq} ${command}\n`); },
    read() {
      if (!existsSync(statePath)) return null;
      const text = readFileSync(statePath, 'utf8');
      const [header] = text.split('\n');
      const [, session, rev, hotkey, ack, status] = header.split(' ');
      return { session, rev: Number(rev), hotkey: Number(hotkey), ack: Number(ack), status, text };
    },
  };
}

test('publishes scoped state and dispatches fixed commands via the owner controller', async (t) => {
  const f = fixture(t);
  const heartbeat = setInterval(f.heartbeat, 400);
  t.after(() => clearInterval(heartbeat));
  f.start();
  const initial = f.read();
  assert.deepEqual([initial.session, initial.hotkey, initial.ack, initial.status], [f.token, 18, 0, 'idle']);
  assert.ok(initial.rev > 0);
  assert.match(initial.text, /\np alpha 0 1 1 Alpha_Name\np bravo 0 1 0 Bravo\n/);
  assert.match(initial.text, /\ni medkit Medical Kit\ni ammo_5.45x39_ap 5.45×39 AP rounds\n/);
  assert.ok(initial.text.endsWith(`i long_label a${'界'.repeat(31)}\nEND\n`));
  assert.doesNotMatch(initial.text, /bad;name|\r/);
  await delay(25);
  f.send(1, 'god alpha on 0');
  const firstDispatch = await until(() => f.read().ack === 1 && f.read());
  const queued = await until(() => f.read().status === 'queued' && f.read());
  assert.equal(queued.ack, 1);
  assert.ok(queued.rev > initial.rev);
  f.send(2, 'give alpha ammo_5.45x39_ap 10');
  const secondDispatch = await until(() => f.read().ack === 2 && f.read());
  await until(() => f.read().ack === 2 && f.read().status === 'queued');
  assert.deepEqual(f.calls, [
    { action: 'god', id: 'alpha', value: 'on', count: undefined },
    { action: 'give', id: 'alpha', value: 'ammo_5.45x39_ap', count: 10 },
  ]);
  assert.ok(secondDispatch.rev - firstDispatch.rev >= 975);
  f.send(3, 'noclip alpha off 0');
  await until(() => f.read().ack === 3 && f.read().status === 'failed');
  assert.equal(f.calls.at(-1).action, 'noclip');
});

test('rejects stale, unsupported, non-catalog and out-of-scope requests across helper and session restarts', async (t) => {
  const f = fixture(t);
  const heartbeat = setInterval(f.heartbeat, 400);
  t.after(() => clearInterval(heartbeat));
  f.send(1, 'give alpha medkit 1');
  f.start();
  await until(() => f.statuses.length >= 2);
  assert.equal(f.read().ack, 0);
  assert.equal(f.calls.length, 0);
  for (const [seq, input] of [[1, 'give bravo medkit 1'], [2, 'give alpha uncatalogued 1'], [3, 'ban alpha on 0']]) {
    f.send(seq, input);
    await until(() => f.read().ack === seq && f.read().status === 'failed');
  }
  assert.equal(f.calls.length, 0);
  f.send(4, 'give alpha medkit 1');
  await until(() => f.read().ack === 4 && f.read().status === 'queued');
  const old = f.read();
  f.close();
  f.send(5, 'give alpha medkit 5');
  f.start();
  await until(() => f.read().rev > old.rev + 1);
  assert.equal(f.read().ack, 4);
  f.send(4, 'give alpha medkit 1');
  const token = f.rotate();
  await until(() => f.read().session === token);
  assert.equal(f.read().ack, 0);
  f.send(6, 'give alpha medkit 1', old.session);
  const rev = f.read().rev;
  await until(() => f.read().rev > rev);
  assert.equal(f.read().ack, 0);
  assert.equal(f.calls.length, 1);
});

test('fails closed on stale heartbeats, offline markers, stale rosters and linked files', async (t) => {
  const f = fixture(t);
  const stale = new Date(Date.now() - 10_000);
  utimesSync(f.readyPath, stale, stale);
  f.start();
  assert.deepEqual(f.statuses, ['idle']);
  assert.equal(f.read(), null);
  writeFileSync(join(f.files, 'link.txt'), 'offline');
  f.heartbeat();
  await until(() => f.statuses.length >= 2);
  assert.equal(f.read(), null);
  writeFileSync(join(f.files, 'link.txt'), 'online');
  const copy = join(f.files, 'heartbeat-link.txt');
  linkSync(f.readyPath, copy);
  await until(() => f.statuses.length >= 3);
  assert.equal(f.read(), null);
  rmSync(copy);
  f.heartbeat();
  await until(() => f.read());
  assert.equal(f.statuses.at(-1), 'active');
  f.admin.close();
  const roster = join(f.server, '.admin', 'players.json');
  writeFileSync(roster, JSON.stringify({ updatedAt: stale.getTime(), players: [] }));
  f.send(1, 'give alpha medkit 1');
  const snapshot = f.read();
  await until(() => f.statuses.at(-1) === 'idle');
  assert.deepEqual(f.read(), snapshot);
  assert.equal(f.calls.length, 0);
});

test('standalone helper emits only heartbeat lines and exits when the overlay closes stdin', async (t) => {
  const f = fixture(t);
  for (const name of ['admin.mjs', 'owner-ui.mjs']) {
    copyFileSync(new URL(`../dedicated/${name}`, import.meta.url), join(f.server, name));
  }
  writeFileSync(join(f.server, 'AdminOverlay.cfg'), 'gameFolder=relative/path\n');
  const child = spawn(process.execPath, ['owner-ui.mjs'], { cwd: f.server, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const closed = once(child, 'close');
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  await until(() => stdout === 'idle\nidle\n' || stdout.length > 'idle\nidle\n'.length);
  child.stdin.end();
  assert.deepEqual(await closed, [0, null]);
  assert.match(stdout, /^(?:idle\n){2,}$/);
  assert.equal(stderr, '');
  assert.equal(existsSync(f.statePath), false);
});
