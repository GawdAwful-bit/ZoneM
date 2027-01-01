import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCertificate } from '../dedicated/certificate.mjs';
import {
  advertise,
  directory,
  listServers,
  normalizeListing,
  publicIPv4,
  signedMessage,
  unlist,
} from '../master/directory.mjs';
import { startMaster } from '../master/master.mjs';

test('official directory uses Web PKI on HTTPS and strips extra fields', () => {
  const doc = JSON.parse(readFileSync(new URL('../master/official.json', import.meta.url)));
  assert.deepEqual(directory({ ...doc, token: 'not shared' }), doc);
  for (const bad of [
    { host: 'localhost' },
    { host: doc.host + '.example.com' },
    { port: 80 },
    { caPem: 'invalid' },
  ])
    assert.throws(() => directory({ ...doc, ...bad }));
});

const local = '127.0.0.1';
const publicHost = '8.8.4.4';
const masterTls = createCertificate(publicHost);
const gameTls = createCertificate(local);
const otherTls = createCertificate(local);
const publicGameTls = createCertificate(publicHost);

const descriptor = (port, host = local, caPem = masterTls.cert) => ({
  type: 'zonem-directory',
  v: 1,
  host,
  port,
  caPem,
});
const ad = (caPem = gameTls.cert) => ({
  name: 'Cordon Test',
  port: 25370,
  caPem,
  description: 'A public listing',
  region: 'NA',
  tags: 'co-op',
  mods: '',
  build: 'test',
  map: 'Cordon',
  online: 1,
  maxPlayers: 8,
  password: true,
});

async function launch(t, options = {}) {
  const server = await startMaster({ host: local, port: 0, publicHost: local, ...masterTls, ...options });
  t.after(() => server.close());
  return descriptor(server.port);
}

async function json(target, path, value, headers = {}) {
  return new Promise((resolve, reject) => {
    const body = typeof value === 'string' ? value : JSON.stringify(value);
    const req = request(
      {
        hostname: target.host,
        port: target.port,
        path,
        ca: target.caPem,
        agent: false,
        method: body === undefined ? 'GET' : 'POST',
        signal: AbortSignal.timeout(3000),
        headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) },
      },
      async (res) => {
        try {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch (error) {
          reject(error);
        }
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test(
  'lists only opted-in, fresh advertisements and lets their owner remove them',
  { timeout: 10000 },
  async (t) => {
    const target = await launch(t, { listingTtlMs: 600 });
    assert.deepEqual(await listServers(target), []);
    const listing = ad();
    await advertise(target, { ...listing, token: 'test-only', passwordText: 'test-only' }, gameTls.key);
    const [first] = await listServers(target);
    assert.deepEqual(first, { ...listing, host: local });
    await assert.rejects(advertise(target, listing, otherTls.key), { status: 403 });
    await assert.rejects(advertise(target, ad(otherTls.cert), otherTls.key), { status: 409 });
    await assert.rejects(unlist(target, ad(otherTls.cert), otherTls.key), { status: 409 });
    await advertise(target, { ...listing, online: 2 }, gameTls.key);
    assert.equal((await listServers(target))[0].online, 2);
    await unlist(target, listing, gameTls.key);
    assert.deepEqual(await listServers(target), []);
    await advertise(target, listing, gameTls.key);
    await setTimeout(650);
    assert.deepEqual(await listServers(target), []);
  },
);

test('uses only the configured loopback override, requires matching SAN and consumes a signature once', async (t) => {
  const target = await launch(t, { publicHost });
  await assert.rejects(advertise(target, ad(), gameTls.key), { status: 400 });
  const listing = normalizeListing(ad(publicGameTls.cert));
  const spoof = { 'X-Forwarded-For': '1.1.1.1', Forwarded: 'for=1.1.1.1' };
  const {
    body: { nonce },
  } = await json(target, '/v1/challenge', {}, spoof);
  const signature = sign('sha256', signedMessage('advertise', nonce, listing), publicGameTls.key).toString(
    'base64url',
  );
  const signed = { nonce, signature, listing: { ...listing, host: '1.1.1.1' } };
  assert.equal((await json(target, '/v1/advertise', signed, spoof)).status, 200);
  assert.equal((await json(target, '/v1/advertise', signed)).status, 403);
  assert.deepEqual(await listServers(target), [{ ...listing, host: publicHost }]);

  const {
    body: { nonce: second },
  } = await json(target, '/v1/challenge', {});
  const secondSignature = sign(
    'sha256',
    signedMessage('advertise', second, listing),
    publicGameTls.key,
  ).toString('base64url');
  const modified = { nonce: second, signature: secondSignature, listing: { ...listing, online: 3 } };
  assert.equal((await json(target, '/v1/advertise', modified)).status, 403);
  assert.equal((await listServers(target))[0].online, 1);
});

test('bounds bodies, challenges and request rates', { timeout: 10000 }, async (t) => {
  const target = await launch(t);
  assert.equal((await json(target, '/v1/challenge', 'x'.repeat(13000))).status, 413);
  await assert.rejects(advertise(target, { ...ad(), online: 9 }, gameTls.key), /player counts/);
  await assert.rejects(advertise(target, { ...ad(), mods: [] }, gameTls.key), /listing mods/);
  for (let index = 0; index < 8; index++) assert.equal((await json(target, '/v1/challenge', {})).status, 200);
  assert.equal((await json(target, '/v1/challenge', {})).status, 429);
  for (let index = 0; index < 110; index++) assert.equal((await json(target, '/v1/servers')).status, 200);
  assert.equal((await json(target, '/v1/servers')).status, 429);
});

test('limits listings per advertised address and permits existing heartbeats at capacity', async (t) => {
  const target = await launch(t);
  for (let index = 0; index < 16; index++)
    await advertise(target, { ...ad(), port: 25370 + index }, gameTls.key);
  await assert.rejects(advertise(target, { ...ad(), port: 25400 }, gameTls.key), { status: 429 });
  await advertise(target, { ...ad(), online: 3 }, gameTls.key);
  const result = await listServers(target);
  assert.equal(result.length, 16);
  assert.equal(result.find(({ port }) => port === 25370).online, 3);
});

test('validates IPv4 descriptors and verifies master TLS with the descriptor certificate', async (t) => {
  const target = await launch(t);
  assert.deepEqual(directory(target), target);
  assert.throws(() => directory({ ...target, host: '10.0.0.5' }), /Invalid ZoneM directory descriptor/);
  assert.throws(() => directory({ ...target, host: '1.1.1.1' }), /IP subject alternative name/);
  await assert.rejects(listServers({ ...target, caPem: otherTls.cert }), {
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  for (const reserved of [
    '0.0.0.0',
    '10.0.0.5',
    '100.127.1.1',
    '127.0.0.10',
    '169.254.1.2',
    '172.31.1.2',
    '192.0.2.4',
    '192.168.1.3',
    '198.19.1.2',
    '198.51.100.4',
    '203.0.113.2',
    '224.0.0.3',
    '255.0.0.4',
  ]) {
    assert.equal(publicIPv4(reserved), false);
  }
  assert.equal(publicIPv4(publicHost), true);
});

test(
  'Windows package is clean and setup writes both descriptors and the firewall port',
  {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
    timeout: 15000,
  },
  (t) => {
    const parent = realpathSync(tmpdir());
    const temp = mkdtempSync(join(parent, 'zonem master '));
    t.after(() => {
      assert.equal(dirname(temp), parent);
      assert.equal(realpathSync(temp), temp);
      // Windows may briefly retain the just-executed packaged runtime.
      rmSync(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    });
    const license = join(temp, 'license');
    const output = join(temp, 'server with spaces');
    writeFileSync(license, 'Packaging fixture');
    const packaging = fileURLToPath(new URL('../master/package.mjs', import.meta.url));
    const run = (command, args) => spawnSync(command, args, { encoding: 'utf8', cwd: temp, timeout: 10000 });
    assert.equal(run(process.execPath, [packaging, license, output]).status, 0);
    assert.deepEqual(readdirSync(output).sort(), [
      'NODE-LICENSE.txt',
      'allow-port.bat',
      'allow-port.ps1',
      'certificate.mjs',
      'directory.mjs',
      'master.mjs',
      'node.exe',
      'start.bat',
      'stop.bat',
    ]);
    const cli = (args) => run(join(output, 'node.exe'), [join(output, 'master.mjs'), 'setup', ...args]);
    assert.equal(cli(['192.168.0.1']).status, 1);
    assert.ok(!existsSync(join(output, 'master-data')));
    assert.equal(cli([publicHost, '25471']).status, 0);
    assert.equal(cli([publicHost, '25472']).status, 1);
    assert.equal(readFileSync(join(output, 'server.cfg'), 'utf8'), 'port=25471\n');
    const shared = directory(JSON.parse(readFileSync(join(output, 'ZoneM-directory.json'), 'utf8')));
    const loopback = directory(JSON.parse(readFileSync(join(output, 'ZoneM-local.json'), 'utf8')));
    assert.deepEqual(loopback, { ...shared, host: local });
    assert.equal(shared.host, publicHost);
    assert.equal(shared.port, 25471);
  },
);
