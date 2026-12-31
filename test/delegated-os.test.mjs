import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { roleAclPlan, validateIdentities, verifyModeration } from '../harness/delegated-os.mjs';

const identities = { owner: 1200, moderator: 65000, observer: 65001 };

test('delegated OS fixture refuses root, shared identities and ambiguous UID values', () => {
  assert.equal(validateIdentities(identities), identities);
  for (const record of [
    { ...identities, owner: 0 }, { ...identities, moderator: identities.owner },
    { ...identities, observer: identities.moderator }, { ...identities, observer: '65001' },
    { ...identities, observer: 0xffffffff }, { ...identities, observer: 12.5 },
    { ...identities, unrelated: 9000 },
  ]) assert.throws(() => validateIdentities(record), /three distinct, non-root/);
});

test('ACL plan confines each delegate to its own fixture channel and preserves owner readback', () => {
  const server = join('fixture', 'server');
  const roles = join(server, '.admin-roles');
  assert.deepEqual(roleAclPlan(server, identities), [
    [join(roles, 'moderator'), 'u:65000:r-x'],
    [join(roles, 'observer'), 'u:65001:r-x'],
    [join(roles, 'moderator', 'inbox'), 'u:65000:rwx,d:u:1200:r--'],
  ]);
});

function moderation(action) {
  const requestId = `fixture-${action}`;
  const base = { role: 'moderator', action, id: 'fixture-delegated-player', requestId };
  return {
    accepted: { ...base, outcome: 'accepted' },
    completed: { ...base, outcome: 'completed', code: 'changed' },
    receipt: { requestId, outcome: 'completed', code: 'changed' },
  };
}

test('owner evidence requires denied lifecycle and exact paired receipts for ban and unban', () => {
  const rejected = { role: 'moderator', action: 'invalid', outcome: 'rejected' };
  const ban = moderation('ban');
  const unban = moderation('unban');
  assert.doesNotThrow(() => verifyModeration([rejected, ban.accepted, ban.completed], [ban.receipt], 'banned'));
  const events = [rejected, ban.accepted, ban.completed, unban.accepted, unban.completed];
  const receipts = [ban.receipt, unban.receipt];
  assert.doesNotThrow(() => verifyModeration(events, receipts, 'restored'));
  assert.throws(() => verifyModeration(events.slice(1), receipts, 'restored'), assert.AssertionError);
  assert.throws(() => verifyModeration(events, [unban.receipt, ban.receipt], 'restored'), assert.AssertionError);
  assert.throws(() => verifyModeration([...events, { role: 'moderator', action: 'stop', outcome: 'accepted' }],
    receipts, 'restored'), assert.AssertionError);
  assert.throws(() => verifyModeration(events, [{ ...ban.receipt, code: 'unchanged' }, unban.receipt], 'restored'),
    assert.AssertionError);
});

test('CLI refuses preparation with a root role before provisioning anything', () => {
  const script = fileURLToPath(new URL('../harness/delegated-os.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'prepare', '0', '1'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /existing unprivileged Linux account|three distinct, non-root UIDs/);
});
