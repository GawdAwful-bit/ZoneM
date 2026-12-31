import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, generateKeyPairSync, sign, createHash } from 'node:crypto';
import { authenticate, statement, checkArchive, newer } from '../launcher/updater.mjs';
import { startServer } from '../src/server.mjs';
import { query, profile } from '../launcher/controller.mjs';

test('saved server status shows population without joining or disclosing accounts', async (t) => {
  const server = await startServer({
    port: 0,
    maxPlayers: 7,
    name: 'Cordon',
    accounts: { scout: randomBytes(32).toString('hex') },
  });
  t.after(() => server.close());
  const info = await query({ host: '127.0.0.1', port: server.port, secure: false });
  assert.deepEqual(info, { name: 'Cordon', online: true, players: '0 / 7', latency: info.latency });
  assert.match(info.latency, /^\d+ ms$/);
  assert.equal(server.stats().peakPlayers, 0);
  assert.equal(server.stats().rejected, 0);
});

test('invite imports keep only connection fields and require remote TLS', () => {
  const invite = {
    host: 'example.org',
    port: 25370,
    secure: true,
    id: 'scout',
    token: randomBytes(32).toString('hex'),
  };
  assert.deepEqual(profile(JSON.stringify({ ...invite, ca: 'unexpected path', command: 'ignored' })), invite);
  for (const invalid of [
    { secure: false },
    { token: 'short' },
    { port: 0 },
    { host: 'https://example.org' },
    { id: '../extra' },
  ])
    assert.throws(() => profile(JSON.stringify({ ...invite, ...invalid })));
  assert.throws(() => profile('{"secret":"malformed'), /^Error: Invalid player invite JSON\.$/);
});

test('update requires a newer stable semantic version', () => {
  assert.ok(newer('v0.10.0', 'v0.9.9'));
  for (const bad of ['v0.0.9', 'v0.1.0', 'v0.1.1-beta', 'v01.0.0', 'latest', ''])
    assert.equal(newer(bad, 'v0.1.0'), false);
});

test('signed prerelease binds tag, size, version and archive contents to the release key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const bytes = Buffer.from('package');
  const doc = {
    version: 'v0.3.0',
    tag: 'v0.3.0-playtest.1',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const signed = { ...doc, signature: sign(null, statement(doc), privateKey).toString('base64') };
  assert.deepEqual(authenticate(signed, publicKey), doc);
  assert.throws(() => authenticate(signed), /signature/);
  for (const changed of [
    { tag: doc.version },
    { version: 'v0.4.0' },
    { size: 1 },
    { sha256: '0'.repeat(64) },
  ])
    assert.throws(() => authenticate({ ...signed, ...changed }, publicKey), /signature/);
  checkArchive(bytes, doc);
  assert.throws(() => checkArchive(Buffer.from('corrupt'), doc), /integrity/);
});
