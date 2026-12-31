// Exercise the bundled Worker locally. No listing is sent to a remote service.
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createCertificate } from '../dedicated/certificate.mjs';
import { normalizeListing, signedMessage } from '../master/directory.mjs';

const mf = new Miniflare({
  cf: false,
  workers: [
    {
      config: {
        name: 'directory',
        manifest: {
          mainModule: 'worker.js',
          modules: {
            'worker.js': { type: 'esm', contents: readFileSync('.local/worker-build/worker.js', 'utf8') },
          },
        },
        compatibilityDate: '2026-01-01',
        compatibilityFlags: ['nodejs_compat'],
        env: { DIRECTORY: { type: 'durable-object', worker: 'directory', exportName: 'ZoneMDirectory' } },
        exports: { ZoneMDirectory: { type: 'durable-object', storage: 'sqlite' } },
      },
    },
  ],
});
try {
  const peer = '8.8.4.4';
  const { cert, key } = createCertificate(peer);
  const listing = normalizeListing({
    name: 'Cordon',
    port: 25370,
    caPem: cert,
    description: '',
    region: 'NA',
    tags: '',
    mods: '',
    build: 'test',
    map: 'Cordon',
    online: 1,
    maxPlayers: 8,
    password: false,
  });
  async function send(path, data, status = 200) {
    const res = await mf.dispatchFetch('https://local.test/v1/' + path, {
      method: data ? 'POST' : 'GET',
      body: JSON.stringify(data),
      headers: { 'cf-connecting-ip': peer },
    });
    const result = await res.json();
    assert.equal(res.status, status, path + ' ' + JSON.stringify(result));
    return result;
  }
  async function signed(action) {
    const { nonce } = await send('challenge', {});
    return {
      nonce,
      listing,
      signature: sign('sha256', signedMessage(action, nonce, listing), key).toString('base64url'),
    };
  }
  assert.deepEqual(await send('servers'), []);
  const record = await signed('advertise');
  await send('advertise', record);
  assert.deepEqual(await send('servers'), [{ ...listing, host: peer }]);
  await send('advertise', record, 403);
  await send('unlist', await signed('advertise'), 403);
  await send('unlist', await signed('unlist'));
  assert.deepEqual(await send('servers'), []);
  console.log('Worker listing, replay rejection, invalid signature and removal passed.');
  if (process.argv.includes('--expiry')) {
    await send('advertise', await signed('advertise'));
    await delay(61000);
    assert.deepEqual(await send('servers'), []);
    console.log('Expired listing removed.');
  }
} finally {
  await mf.dispose();
}
