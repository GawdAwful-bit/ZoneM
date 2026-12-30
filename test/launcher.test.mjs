import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { startServer } from '../src/server.mjs';
import { query, profile, newer, applyPayload, payloadFiles } from '../launcher/controller.mjs';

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

test('update rolls back partial changes, replaces installed scripts and leaves saves intact', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(name, value) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  }
  const get = (name) => readFileSync(join(root, name), 'utf8');
  const bundle = { schema: 1, version: 'v1.0.1', files: {} };
  for (const name of payloadFiles) {
    put('payload/' + name, 'old');
    if (name.endsWith('.script')) put('Game/' + name.slice(7), 'old');
    bundle.files[name] = 'new ' + name;
  }
  put('Game/appdata/savedgames/test.scop', 'saved');
  assert.throws(() => applyPayload(root, bundle, 'v9.0.0'), /Incompatible/);
  // The last replacement should fail if its original file is missing.
  assert.throws(() => applyPayload(root, bundle, bundle.version), /ENOENT/);
  for (const name of payloadFiles) assert.equal(get('payload/' + name), 'old');
  assert.equal(get('Game/gamedata/scripts/zonem.script'), 'old');
  put('payload/version.txt', 'v1.0.0');
  applyPayload(root, bundle, bundle.version);
  assert.equal(get('payload/version.txt'), bundle.version);
  assert.equal(
    get('Game/gamedata/scripts/zonem_render.script'),
    'new client/gamedata/scripts/zonem_render.script',
  );
  assert.equal(get('Game/appdata/savedgames/test.scop'), 'saved');
});
