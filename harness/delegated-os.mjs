import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const prefix = 'zonem-delegated-os-';
const settings = '# Isolated local administration fixture\n';
const initialBans = '# fixture entries\nfixture-existing\n';
const target = 'fixture-delegated-player';
const actorRoles = ['owner', 'moderator', 'observer'];
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const denied = { code: 'EACCES' };

export function validateIdentities(record) {
  if (!record || Object.keys(record).length !== 3 || !actorRoles.every((role) =>
    Number.isInteger(record[role]) && record[role] > 0 && record[role] < 0xffffffff) ||
    new Set(actorRoles.map((role) => record[role])).size !== 3)
    throw Error('The fixture needs three distinct, non-root UIDs');
  return record;
}

export function roleAclPlan(server, identities) {
  const { owner, moderator, observer } = validateIdentities(identities);
  const roles = join(server, '.admin-roles');
  return [
    [join(roles, 'moderator'), `u:${moderator}:r-x`],
    [join(roles, 'observer'), `u:${observer}:r-x`],
    // admin.mjs publishes moderator request files as 0640. Its group-class
    // mask makes the server UID's inherited ACL readable on those files.
    [join(roles, 'moderator', 'inbox'), `u:${moderator}:rwx,d:u:${owner}:r--`],
  ];
}

function user() {
  if (process.platform !== 'linux' || !process.getuid || !process.geteuid ||
      process.getuid() === 0 || process.getuid() !== process.geteuid())
    throw Error('Run each fixture program as an existing unprivileged Linux account');
  return process.geteuid();
}

function ownedDirectory(path, mode) {
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, mode);
}

function ownedFile(path, contents, mode) {
  writeFileSync(path, contents, { flag: 'wx', mode: 0o600 });
  chmodSync(path, mode);
}

function prepare(moderator, observer) {
  const identities = validateIdentities({ owner: user(), moderator: Number(moderator), observer: Number(observer) });
  const root = mkdtempSync(join(realpathSync('/tmp'), prefix));
  const server = join(root, 'server');
  const roles = join(server, '.admin-roles');
  try {
    ownedDirectory(server, 0o711);
    ownedDirectory(roles, 0o711);
    ownedDirectory(join(roles, 'moderator'), 0o700);
    ownedDirectory(join(roles, 'moderator', 'inbox'), 0o700);
    ownedDirectory(join(roles, 'observer'), 0o700);
    for (const [path, acl] of roleAclPlan(server, identities))
      execFileSync('setfacl', ['-m', acl, path], { stdio: ['ignore', 'ignore', 'inherit'] });
    ownedFile(join(server, 'server.cfg'), settings, 0o600);
    ownedFile(join(server, 'bans.txt'), initialBans, 0o600);
    ownedFile(join(root, 'identities.json'), JSON.stringify(identities), 0o644);
    ownedFile(join(root, 'delegated-os.mjs'), readFileSync(new URL(import.meta.url)), 0o644);
    ownedFile(join(root, 'admin.mjs'), readFileSync(new URL('../dedicated/admin.mjs', import.meta.url)), 0o644);
    chmodSync(root, 0o711);
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true }); // Newly allocated above.
    throw error;
  }
}

function fixture(path, role) {
  const uid = user();
  if (!path || dirname(path) !== realpathSync('/tmp') ||
      !/^zonem-delegated-os-[a-zA-Z0-9]{6}$/.test(basename(path)) || realpathSync(path) !== path)
    throw Error('Expected the canonical path of a generated fixture');
  const identities = validateIdentities(readJson(join(path, 'identities.json')));
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== identities.owner || (info.mode & 0o022) !== 0 || identities[role] !== uid)
    throw Error('Unexpected fixture owner or effective UID for this role');
  const server = join(path, 'server');
  return { path, server, uid, identities, control: join(server, '.admin'), roles: join(server, '.admin-roles'),
    bannedFile: join(server, 'bans.txt'), cli: join(path, 'admin.mjs') };
}

function cli(f, role, ...args) {
  const result = spawnSync(process.execPath, [f.cli, '--directory', f.server, '--role', role, ...args],
    { encoding: 'utf8', timeout: 35_000, windowsHide: true });
  if (result.error) throw result.error;
  return result;
}

function allowed(f, role, ...args) {
  const result = cli(f, role, ...args);
  assert.equal(result.status, 0, `Expected ${role} ${args[0]} to succeed. ${result.stderr.trim()}`);
  return JSON.parse(result.stdout);
}

function refused(f, role, action, pattern, ...args) {
  const result = cli(f, role, action, ...args);
  assert.equal(result.status, 1, `Expected ${role} ${action} to be refused.`);
  assert.match(result.stderr, pattern);
}

function mustDenyOpen(path, flags) {
  assert.throws(() => closeSync(openSync(path, flags, 0o600)), denied);
}

function checkRoleFiles(f, role, other) {
  const ownDir = join(f.roles, role);
  const endpoint = join(ownDir, 'endpoint.json');
  assert.equal(allowed(f, role, 'status').state, 'ready');
  const { pid, epoch } = readJson(endpoint);
  assert.ok(lstatSync(endpoint).uid === f.identities.owner && Number.isInteger(pid) && pid > 1 && pid !== process.pid);
  // Signal zero does not send a signal. EPERM confirms an ordinary cross-UID
  // process check, which the production status API must still report as ready.
  assert.throws(() => process.kill(pid, 0), { code: 'EPERM' });
  for (const path of [join(f.control, 'endpoint.json'), join(f.control, 'moderation.ndjson'),
    f.bannedFile, join(f.server, 'server.cfg'), join(f.roles, other, 'endpoint.json')]) mustDenyOpen(path, 'r');
  for (const dir of [f.server, f.control, ownDir, join(f.roles, other, 'inbox')])
    mustDenyOpen(join(dir, '.fixture-write-probe'), 'wx');
  mustDenyOpen(endpoint, 'r+');
  refused(f, 'owner', 'status', /owned by the operator/);
  refused(f, other, 'status', /EACCES/);
  return epoch;
}

async function waitFor(check, description, timeout = 6000) {
  const limit = performance.now() + timeout;
  while (!check()) {
    if (performance.now() >= limit) throw Error(`Timed out waiting for ${description}`);
    await delay(25);
  }
}

async function runOwner(f) {
  const { startAdmin } = await import(pathToFileURL(f.cli));
  const unexpected = [];
  const controller = startAdmin(f.server, {
    bannedFile: f.bannedFile,
    protectedPaths: [join(f.server, 'server.cfg')],
    onLifecycle: (action) => { unexpected.push(action); throw Error('Fixture lifecycle not authorized'); },
    onPlaytest: ({ action }) => { unexpected.push(action); return false; },
    onError: (code) => unexpected.push(code),
  });
  const stopped = Promise.withResolvers();
  const stop = () => stopped.resolve();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const timer = setTimeout(() => stopped.reject(Error('Fixture owner exceeded its deadline')), 90_000);
  try {
    ownedFile(join(f.path, 'owner.ready'), `${process.pid}\n`, 0o600);
    await stopped.promise;
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    controller.close();
  }
  assert.deepEqual(unexpected, [], 'The operator controller dispatched an unexpected action or reported an error');
}

async function moderator(f) {
  const epoch = checkRoleFiles(f, 'moderator', 'observer');
  refused(f, 'moderator', 'stop', /cannot run/);
  const queue = join(f.roles, 'moderator', 'inbox', 'request.json');
  // An ordinary owner-only action in this role's inbox must still be refused
  // by the server. No owner role claim or altered file layout is involved.
  writeFileSync(queue, JSON.stringify({ epoch, action: 'stop', requestId: randomUUID(), createdAt: Date.now() }),
    { flag: 'wx', mode: 0o640 });
  await waitFor(() => !existsSync(queue), 'the moderator inbox to drain');
  assert.equal(allowed(f, 'moderator', 'status').state, 'ready');
  const ban = allowed(f, 'moderator', 'ban', target);
  assert.equal(ban.outcome, 'completed');
  assert.equal(ban.code, 'changed');
  const receipts = join(f.roles, 'moderator', 'receipts.json');
  assert.ok(readJson(receipts).some((row) => row.epoch === epoch && row.requestId === ban.requestId));
  mustDenyOpen(receipts, 'r+');
  return { role: 'moderator', uid: f.uid, state: 'ready', ban: ban.code };
}

function observer(f) {
  checkRoleFiles(f, 'observer', 'moderator');
  refused(f, 'observer', 'ban', /cannot run/, target);
  mustDenyOpen(join(f.roles, 'moderator', 'receipts.json'), 'r');
  return { role: 'observer', uid: f.uid, state: 'ready' };
}

export function verifyModeration(events, receipts, phase) {
  const actions = phase === 'banned' ? ['ban'] : phase === 'restored' ? ['ban', 'unban'] : null;
  if (!actions) throw Error('Unknown verification phase');
  assert.ok(events.every(({ role }) => role === 'moderator'));
  assert.deepEqual(events.map(({ action, outcome }) => [action, outcome]),
    [['invalid', 'rejected'], ...actions.flatMap((action) => [[action, 'accepted'], [action, 'completed']])]);
  assert.equal(receipts.length, actions.length);
  for (const [index, receipt] of receipts.entries()) {
    const [accepted, completed] = events.slice(1 + index * 2, 3 + index * 2);
    assert.equal(accepted.requestId, completed.requestId);
    assert.equal(accepted.id, target);
    assert.equal(completed.id, target);
    assert.deepEqual([receipt.requestId, receipt.outcome, receipt.code], [completed.requestId, 'completed', 'changed']);
    assert.equal(completed.code, 'changed');
  }
}

function verify(f, phase) {
  const events = readFileSync(join(f.control, 'moderation.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const receipts = readJson(join(f.roles, 'moderator', 'receipts.json'));
  const { epoch } = readJson(join(f.control, 'endpoint.json'));
  verifyModeration(events, receipts, phase);
  assert.ok(receipts.every((receipt) => receipt.epoch === epoch), 'Every receipt must come from the fixture epoch');
  assert.equal(readFileSync(join(f.server, 'server.cfg'), 'utf8'), settings);
  assert.equal(readFileSync(f.bannedFile, 'utf8'), phase === 'banned' ? initialBans + `${target}\n` : initialBans);
  assert.equal(existsSync(join(f.control, 'audit.ndjson')), false);
  assert.equal(existsSync(join(f.roles, 'observer', 'inbox')), false);
  return { phase, moderationReceipts: receipts.length };
}

async function main([command, first, second, ...extra]) {
  if (extra.length || !first || !['prepare', 'owner', 'wait-ready', 'observer', 'moderator', 'unban', 'verify', 'cleanup'].includes(command))
    throw Error('Use prepare with two UIDs, then run the documented fixture roles');
  if (command === 'prepare') return prepare(first, second);
  const role = command === 'observer' ? 'observer' : ['moderator', 'unban'].includes(command) ? 'moderator' : 'owner';
  const f = fixture(first, role);
  if (command === 'owner') return runOwner(f);
  if (command === 'wait-ready') {
    await waitFor(() => existsSync(join(f.path, 'owner.ready')), 'the fixture owner');
    return allowed(f, 'owner', 'status');
  }
  if (command === 'observer') return observer(f);
  if (command === 'moderator') return moderator(f);
  if (command === 'unban') {
    const result = allowed(f, 'moderator', 'unban', target);
    assert.equal(result.outcome, 'completed');
    assert.equal(result.code, 'changed');
    return { role, uid: f.uid, unban: result.code };
  }
  if (command === 'verify') return verify(f, second);
  if (existsSync(join(f.path, 'owner.ready')))
    assert.equal(readJson(join(f.control, 'endpoint.json')).state, 'stopped', 'Stop the fixture owner before cleanup');
  rmSync(f.path, { recursive: true });
}

if (import.meta.main) {
  const result = await main(process.argv.slice(2));
  if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result));
}
