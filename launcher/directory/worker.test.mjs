import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { Directory, advertise, listServers, maxListings, maxPerHost, publicIPv4, ttlMs, validModsUrl, validateListing } from './worker.mjs';

const host = '8.8.8.8';
const url = 'https://directory.example/v1/servers';
const endpoint = (source, port = 5445, name = 'Stock RayLink') => ({ name, host: source, port });

test('public IPv4 uses canonical unicast and excludes special-purpose ranges', () => {
  for (const address of ['1.1.1.1', '8.8.8.8', '172.15.1.1', '172.32.0.1', '100.63.1.1', '100.128.0.1']) {
    assert.equal(publicIPv4(address), true, address);
  }
  for (const address of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.1.0.1',
    '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.0.0.9', '192.0.2.1', '192.88.99.1',
    '192.168.0.1', '198.18.0.1', '198.19.0.1', '198.51.100.42', '203.0.113.4', '224.0.0.1', '255.255.255.255',
    '8.08.8.8', '256.8.8.8', '8.8.8.8, 1.1.1.1', '8.8.8.8\n', '::ffff:8.8.8.8', '8.8.8.8:5445', null]) {
    assert.equal(publicIPv4(address), false, String(address));
  }
});

test('only the source address is used, with a trimmed name and integral UDP port', () => {
  const payload = { name: '  Stock_RayLink-1.1 ', port: 65535, host: '1.1.1.1', ip: '1.1.1.1' };
  assert.deepEqual(validateListing(payload, host), endpoint(host, 65535, 'Stock_RayLink-1.1'));
  assert.deepEqual(validateListing({ name: 'RL', port: 1 }, host), endpoint(host, 1, 'RL'));
  for (const bad of [null, [], { name: 'x', port: 5445 }, { name: 'x'.repeat(49), port: 5445 },
    { name: 'Zoné', port: 5445 }, { name: 'Zone\nM', port: 5445 }, { name: 'ZoneM', port: '5445' },
    { name: 'ZoneM', port: 5445.5 }, { name: 'ZoneM', port: 0 }, { name: 'ZoneM', port: 65536 }]) {
    assert.equal(validateListing(bad, host), undefined);
  }
  assert.equal(validateListing(payload, '192.168.1.1'), undefined);
});

test('optional manifest pointer accepts only a bounded HTTPS public DNS URL and simple JSON path', () => {
  const prefix = 'https://cdn.example.com/';
  const maxUrl = prefix + 'x'.repeat(320 - prefix.length - 5) + '.json';
  for (const value of [maxUrl, 'HTTPS://CDN.example.com:443/assets_1/~core.2/mods-v2.json']) {
    assert.equal(validModsUrl(value), true, value);
    assert.deepEqual(validateListing({ name: 'RayLink', port: 5445, mods: value }, host), { ...endpoint(host, 5445, 'RayLink'), mods: value });
  }
  for (const value of [null, [], '', maxUrl.replace('.json', 'x.json'), 'http://cdn.example.com/mods.json',
    '//cdn.example.com/mods.json', 'https://cdn.example.com', 'https://a@cdn.example.com/mods.json',
    'https://cdn.example.com:444/mods.json', 'https://cdn.example.com/mods.json#fragment',
    'https://cdn.example.com/mods.json?', 'https://cdn.example.com/mods.json?token=1',
    'https://cdn.example.com\\mods.json', 'https://cdn.example.com/mods.json\n',
    'https://cdn.example.com/my mods.json', 'https://cdn.example.com/mods%2ejson',
    'https://cdn.example.com/../mods.json', 'https://cdn.example.com/mods.JSON',
    'https://8.8.8.8/mods.json', 'https://0x7f.1/mods.json', 'https://[::1]/mods.json',
    'https://localhost/mods.json', 'https://mods.localhost/mods.json', 'https://mods.internal/mods.json',
    'https://mods.home.arpa/mods.json', 'https://mods.lan/mods.json', 'https://mods.local/mods.json',
    'https://-cdn.example.com/mods.json', 'https://cdn..example.com/mods.json',
    'https://cdn.exKmple.com/mods.json', 'https://cdn.example.com./mods.json']) {
    assert.equal(validModsUrl(value), false, String(value));
    assert.equal(validateListing({ name: 'RayLink', port: 5445, mods: value }, host), undefined, String(value));
  }
});

test('refreshes the same host and port in place, and never projects expired entries or storage metadata', () => {
  const first = advertise([], endpoint(host), 1000);
  const refreshed = advertise(first, endpoint(host, 5445, 'Renamed'), 31_000);
  assert.deepEqual(listServers(first, 1000 + ttlMs), []);
  assert.deepEqual(listServers(refreshed, 31_000 + ttlMs - 1), [endpoint(host, 5445, 'Renamed')]);
  assert.deepEqual(listServers(refreshed, 31_000 + ttlMs), []);
  assert.deepEqual(advertise(refreshed, endpoint('1.1.1.1'), 31_000 + ttlMs), [
    { ...endpoint('1.1.1.1'), expiresAt: 31_000 + 2 * ttlMs },
  ]);
});

test('caps new endpoints globally and per address, retains existing entries, and admits again after expiry', () => {
  let shared = [];
  for (let i = 0; i < maxPerHost; i++) shared = advertise(shared, endpoint(host, 5445 + i), 0);
  assert.equal(advertise(shared, endpoint(host, 6000), 1), undefined);
  const refreshed = advertise(shared, endpoint(host, 5445, 'Still here'), 30_000);
  assert.equal(refreshed.length, maxPerHost);
  assert.equal(advertise(refreshed, endpoint(host, 6000), ttlMs).length, 2);

  let all = [];
  for (let i = 1; i <= maxListings; i++) all = advertise(all, endpoint('8.8.8.' + i), 0);
  assert.equal(advertise(all, endpoint('9.9.9.9'), 1), undefined);
  assert.equal(advertise(all, endpoint('8.8.8.1'), 30_000).length, maxListings);
  assert.equal(advertise(all, endpoint('9.9.9.9'), ttlMs).length, 1);
  assert.equal(all.length, maxListings);
});

test('request boundary and Durable Object exchange are exercised entirely in process', async () => {
  let registry;
  let calls = 0;
  let writes = 0;
  const storage = {
    kv: { get: () => registry, put: (_, value) => { writes++; registry = value; } },
    transactionSync: fn => fn(),
  };
  const directory = new Directory({ storage });
  const env = { DIRECTORY: {
    idFromName(name) { assert.equal(name, 'servers-v1'); return 1; },
    get(id) { assert.equal(id, 1); return { fetch: request => { calls++; return directory.fetch(request); } }; },
  } };
  const fetch = (input, init) => worker.fetch(new Request(input, init), env);
  const post = (data, headers = {}, input = url) => fetch(input, {
    method: 'POST', body: data, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': host, ...headers },
  });
  assert.equal((await fetch(url.replace('https:', 'http:'))).status, 403);
  assert.equal((await fetch(url + '/other')).status, 404);
  const methods = await fetch(url, { method: 'OPTIONS' });
  assert.equal(methods.status, 405);
  assert.equal(methods.headers.get('Allow'), 'GET, POST');
  assert.equal((await post('{}', { 'CF-Connecting-IP': '10.0.0.1', 'X-Forwarded-For': host })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', body: '{}', headers: { 'X-Forwarded-For': host } })).status, 403);
  assert.equal((await post('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post(JSON.stringify({ name: 'Lobby', port: 5445, mods: 'https://local/mods.json' }))).status, 400);
  assert.equal((await post('x'.repeat(513))).status, 413);
  assert.equal(calls, 0);

  const published = await post(JSON.stringify({ name: '  Lobby  ', port: 5445, host: '1.1.1.1' }));
  assert.equal(published.status, 204);
  assert.equal(await published.text(), '');
  assert.equal(writes, 1);
  const listings = await fetch(url);
  assert.equal(listings.status, 200);
  assert.equal(listings.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await listings.json(), [endpoint(host, 5445, 'Lobby')]);
  const prefix = 'https://cdn.example.com/';
  const mods = prefix + 'x'.repeat(320 - prefix.length - 5) + '.json';
  const name = 'P'.repeat(48);
  assert.equal((await post(JSON.stringify({ name, port: 65535, mods }))).status, 204);
  assert.deepEqual(await (await fetch(url)).json(), [endpoint(host, 5445, 'Lobby'), { ...endpoint(host, 65535, name), mods }]);
  assert.equal((await post(JSON.stringify({ name, port: 65535 }))).status, 204);
  assert.deepEqual(await (await fetch(url)).json(), [endpoint(host, 5445, 'Lobby'), endpoint(host, 65535, name)]);
  registry = registry.map(entry => ({ ...entry, expiresAt: 0 }));
  assert.deepEqual(await (await fetch(url)).json(), []);
  assert.equal(writes, 3);
});
