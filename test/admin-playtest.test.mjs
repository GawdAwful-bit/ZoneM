import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { adminCommand, startAdmin } from '../dedicated/admin.mjs';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../dedicated/admin.mjs', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const readAudit = (path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

function fixture(t, options, roles = false) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-admin-playtest-'));
  const dir = join(root, '.admin');
  const moderator = join(root, '.admin-roles', 'moderator');
  if (roles) {
    mkdirSync(join(root, '.admin-roles'), { mode: 0o700 });
    mkdirSync(join(moderator, 'inbox'), { mode: 0o700, recursive: true });
    mkdirSync(join(root, '.admin-roles', 'observer'), { mode: 0o700 });
  }
  const controller = startAdmin(root, options);
  t.after(() => {
    controller.close();
    rmSync(root, { recursive: true, force: true });
  });
  const run = (...args) => execute(process.execPath, [cli, '--directory', root, ...args], { timeout: 5000 });
  return { root, dir, moderator, controller, run };
}

test('owner CLI queues each fixed action with validated arguments and records outcomes', async (t) => {
  const calls = [];
  const { dir, run } = fixture(t, { onPlaytest(action) { calls.push(action); return true; } });
  const cases = [
    { args: ['god', 'alpha', 'on'], expected: { action: 'god', id: 'alpha', value: 'on', count: undefined } },
    { args: ['noclip', 'bravo', 'off'], expected: { action: 'noclip', id: 'bravo', value: 'off', count: undefined } },
    { args: ['give', 'alpha', 'wpn_ak74', '10'], expected: { action: 'give', id: 'alpha', value: 'wpn_ak74', count: 10 } },
  ];
  for (const { args, expected } of cases) {
    const { stdout } = await run(...args);
    const receipt = JSON.parse(stdout);
    assert.deepEqual({ outcome: receipt.outcome, code: receipt.code }, { outcome: 'completed', code: 'queued' });
    const audit = readAudit(join(dir, 'audit.ndjson')).filter((row) => row.requestId === receipt.requestId);
    assert.deepEqual(audit.map(({ outcome }) => outcome), ['accepted', 'completed']);
    assert.deepEqual(audit.map(({ action, id, value, count }) => ({ action, id, value, count })), [expected, expected]);
  }
  assert.deepEqual(calls, cases.map(({ expected }) => expected));
});

test('playtest argument validation and owner permission apply at the request inbox', async (t) => {
  let calls = 0;
  const { root, dir, moderator, controller, run } = fixture(t, { onPlaytest() { calls++; return true; } }, true);
  for (const role of ['moderator', 'observer']) {
    await assert.rejects(adminCommand(root, 'god', 'alpha', { role, value: 'on' }), /role cannot run/);
  }
  await assert.rejects(run('give', 'alpha', 'medkit', '01'), /count from 1 to 10/);
  await assert.rejects(run('noclip', 'alpha', 'on', '1'), /Unexpected/);
  await assert.rejects(adminCommand(root, 'give', 'alpha', { value: 'medkit', count: '1' }), /Invalid/);
  const { epoch } = readJson(join(dir, 'endpoint.json'));
  const valid = { action: 'give', id: 'alpha', value: 'medkit', count: 1 };
  const submit = async (queue, command) => {
    const request = { epoch, requestId: randomUUID(), createdAt: Date.now(), ...command };
    writeFileSync(queue, JSON.stringify(request), { flag: 'wx' });
    assert.equal(await controller.poll(), false);
    assert.equal(existsSync(queue), false);
  };
  await submit(join(moderator, 'inbox', 'request.json'), valid);
  const owner = join(dir, 'request.json');
  for (const invalid of [
    { ...valid, value: 'medkit; run_string' }, { ...valid, value: '../medkit' }, { ...valid, value: 'Medkit' },
    { ...valid, value: 'm'.repeat(65) }, { ...valid, id: 'alpha\n' },
    { ...valid, count: 0 }, { ...valid, count: 11 }, { ...valid, count: 1.5 }, { ...valid, count: '1' },
    { ...valid, command: 'exec' }, { ...valid, action: 'exec' }, { action: 'god', id: 'alpha', value: 'ON' },
    { action: 'noclip', id: 'alpha', value: 'on', count: 1 },
  ]) await submit(owner, invalid);
  assert.equal(calls, 0);
  assert.equal(existsSync(join(moderator, 'receipts.json')), false);
  const audit = readAudit(join(dir, 'audit.ndjson'));
  assert.ok(audit.every(({ action, outcome, value }) => action === 'invalid' && outcome === 'rejected' && value === undefined));
  assert.deepEqual(readAudit(join(dir, 'moderation.ndjson')).map(({ action, role }) => [action, role]), [['invalid', 'moderator']]);
});

test('missing, declining, and throwing playtest handlers give failed receipts', async (t) => {
  for (const onPlaytest of [undefined, () => false, () => 'queued', () => { throw Error('private detail'); }]) {
    const { dir, root } = fixture(t, { onPlaytest });
    const { requestId, outcome, code } = await adminCommand(root, 'give', 'alpha', { value: 'medkit', count: 1 });
    assert.deepEqual({ outcome, code }, { outcome: 'failed', code: 'failed' });
    const log = join(dir, 'audit.ndjson');
    assert.deepEqual(readAudit(log).filter((row) => row.requestId === requestId).map((row) => row.outcome), ['accepted', 'failed']);
    assert.doesNotMatch(readFileSync(log, 'utf8'), /private detail/);
  }
});

test('the private player report refreshes periodically and is removed on close', async (t) => {
  const inactive = fixture(t, {});
  assert.equal(existsSync(join(inactive.dir, 'players.json')), false);
  const initial = { id: 'alpha', name: 'Alpha', god: false, noclip: false, supported: true, result: null };
  let player = initial;
  let samples = 0;
  const { dir, root, moderator, controller } = fixture(t, {
    getPlayers() { samples++; return [{ ...player, other: 'private detail' }]; },
  }, true);
  const path = join(dir, 'players.json');
  const first = readJson(path);
  assert.deepEqual(first.players, [initial]);
  player = { ...initial, god: true, result: 'applied' };
  const deadline = Date.now() + 3500;
  while (readJson(path).updatedAt === first.updatedAt && Date.now() < deadline) await delay(30);
  const next = readJson(path);
  assert.ok(next.updatedAt > first.updatedAt);
  assert.deepEqual(next.players, [player]);
  assert.equal(existsSync(join(moderator, 'players.json')), false);
  assert.equal(existsSync(join(root, '.admin-roles', 'observer', 'players.json')), false);
  controller.close();
  const closedSamples = samples;
  assert.equal(existsSync(path), false);
  await delay(1100);
  assert.equal(samples, closedSamples);
  assert.equal(existsSync(path), false);
});
