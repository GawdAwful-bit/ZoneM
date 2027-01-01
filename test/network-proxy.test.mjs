import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { performance } from 'node:perf_hooks';
import { connect as connectTls, createServer as createTlsServer } from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createCertificate } from '../dedicated/certificate.mjs';
import { startNetworkProxy } from '../harness/network-proxy.mjs';

async function target(t, server, host = '127.0.0.1') {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  await once(server.listen(0, host), 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  return server;
}

async function relay(t, server, options = {}) {
  const proxy = await startNetworkProxy({ targetPort: server.address().port, ...options });
  t.after(() => proxy.close());
  return proxy;
}

function closed(socket) {
  return new Promise((resolve) => socket.once('close', resolve));
}

async function client(t, proxy, options = {}) {
  const socket = connect({ host: proxy.host, port: proxy.port, ...options });
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  return socket;
}

async function untilEnd(socket) {
  const chunks = [];
  socket.on('data', (bytes) => chunks.push(bytes));
  await once(socket, 'end');
  return Buffer.concat(chunks);
}

test('rejects non-loopback, ambiguous addresses, invalid bounds and self-targeting', async () => {
  const base = { targetPort: 1 };
  for (const host of ['0.0.0.0', '::', '192.0.2.2', '127.0.0.2', '::ffff:127.0.0.1', 'localhost.', 'example.invalid']) {
    await assert.rejects(startNetworkProxy({ ...base, targetHost: host }), /Target host/);
    await assert.rejects(startNetworkProxy({ ...base, listenHost: host }), /Listener host/);
  }
  for (const [key, value] of [
    ['targetPort', 0], ['targetPort', '1'], ['listenPort', -1], ['listenPort', 65536],
    ['latencyMs', 5001], ['latencyMs', 0.1], ['bytesPerSecond', -1],
    ['bytesPerSecond', Infinity], ['maxConnections', 0], ['maxConnections', 33],
  ]) await assert.rejects(startNetworkProxy({ ...base, [key]: value }), RangeError);
  await assert.rejects(startNetworkProxy({ ...base, listenPort: 1 }), /own listener/);
});

test('transparent relay preserves ordered binary data with an independently delayed direction each way',
  { timeout: 5000 }, async (t) => {
    const server = await target(t, createServer({ allowHalfOpen: true }, (socket) => {
      socket.on('data', (bytes) => seen.push({ bytes, at: performance.now() }));
      socket.on('end', () => {
        markSeen();
        socket.end(Buffer.concat(seen.map(({ bytes }) => bytes)));
      });
    }));
    const seen = [];
    let markSeen;
    const requestSeen = new Promise((resolve) => { markSeen = resolve; });
    const proxy = await relay(t, server, { listenHost: 'localhost', targetHost: 'localhost', latencyMs: 55 });
    assert.equal(proxy.host, '127.0.0.1');
    const socket = await client(t, proxy, { allowHalfOpen: true });
    const response = untilEnd(socket);
    const chunks = [Buffer.from([0, 255, 1, 254]), Buffer.from([2, 0, 253, 0])];
    const started = performance.now();
    socket.write(chunks[0]);
    socket.end(chunks[1]);
    await requestSeen;
    const backendEnd = performance.now();
    assert.deepEqual(await response, Buffer.concat(chunks));
    assert.ok(seen[0].at - started >= 45, 'upstream delay');
    assert.ok(performance.now() - backendEnd >= 45, 'downstream delay');
  });

test('rate-limits both directions while preserving order and half-close', { timeout: 5000 }, async (t) => {
  const input = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 251));
  let transferredAt;
  const server = await target(t, createServer({ allowHalfOpen: true }, (socket) => {
    const received = [];
    socket.on('data', (bytes) => received.push(bytes));
    socket.on('end', () => {
      transferredAt = performance.now();
      socket.end(Buffer.concat(received));
    });
  }));
  const proxy = await relay(t, server, { bytesPerSecond: 8192 });
  const socket = await client(t, proxy, { allowHalfOpen: true });
  const output = untilEnd(socket);
  const begun = performance.now();
  socket.end(input);
  assert.deepEqual(await output, input);
  assert.ok(transferredAt - begun >= 475, '4096 bytes upstream at 8192 B/s');
  assert.ok(performance.now() - transferredAt >= 475, '4096 bytes downstream at 8192 B/s');
});

test('an early FIN does not discard the opposite direction’s delayed data', { timeout: 5000 }, async (t) => {
  const received = Promise.withResolvers();
  const server = await target(t, createServer({ allowHalfOpen: true }, (socket) => {
    untilEnd(socket).then(received.resolve, received.reject);
    socket.end('server finished writing first');
  }));
  const proxy = await relay(t, server, { latencyMs: 60 });
  const socket = await client(t, proxy, { allowHalfOpen: true });
  assert.equal((await untilEnd(socket)).toString(), 'server finished writing first');
  socket.end('client still has buffered data');
  assert.equal((await received.promise).toString(), 'client still has buffered data');
});

test('supports a large transfer when readers temporarily stop consuming', { timeout: 5000 }, async (t) => {
  const server = await target(t, createServer((socket) => {
    socket.pause();
    setTimeout(() => socket.pipe(socket), 50);
  }));
  const proxy = await relay(t, server);
  const socket = await client(t, proxy, { allowHalfOpen: true });
  const input = Buffer.from(Array.from({ length: 768 * 1024 }, (_, index) => index % 251));
  const response = untilEnd(socket);
  socket.pause();
  socket.end(input);
  await sleep(80);
  socket.resume();
  assert.deepEqual(await response, input);
});

test('keeps TLS end to end and permits reconnect after a brief outage', { timeout: 7000 }, async (t) => {
  const { cert, key } = createCertificate('127.0.0.1');
  const server = await target(t, createTlsServer({ cert, key }, (socket) => socket.pipe(socket)));
  const proxy = await relay(t, server, { latencyMs: 10, bytesPerSecond: 64 * 1024 });

  async function secureClient(ca = cert) {
    const socket = connectTls({ host: proxy.host, port: proxy.port, ca });
    socket.on('error', () => {});
    t.after(() => socket.destroy());
    await once(socket, 'secureConnect');
    assert.equal(socket.authorized, true);
    return socket;
  }

  await assert.rejects(secureClient(createCertificate('127.0.0.1').cert));
  const first = await secureClient();
  const echo = once(first, 'data');
  first.write('before');
  assert.equal((await echo)[0].toString(), 'before');

  const firstClosed = closed(first);
  const reopened = proxy.disconnectFor(250);
  await assert.rejects(proxy.disconnectFor(100), /already in progress/);
  await firstClosed;
  await assert.rejects(secureClient());
  assert.equal(await reopened, true);

  const again = await secureClient();
  const secondEcho = once(again, 'data');
  again.write('after');
  assert.equal((await secondEcho)[0].toString(), 'after');
});

test('limits active connections and closes idempotently during an outage', { timeout: 5000 }, async (t) => {
  const server = await target(t, createServer(() => {}));
  const proxy = await relay(t, server, { maxConnections: 1 });
  const reached = once(server, 'connection');
  const first = await client(t, proxy);
  await reached;
  const refused = connect({ host: proxy.host, port: proxy.port });
  refused.on('error', () => {});
  await closed(refused);

  const firstClosed = closed(first);
  const outage = proxy.disconnectFor(10_000);
  await assert.rejects(proxy.disconnectFor(0), /Outage duration/);
  const stopping = proxy.close();
  assert.equal(proxy.close(), stopping);
  assert.equal(await outage, false);
  await stopping;
  await firstClosed;
  await assert.rejects(proxy.disconnectFor(10), /closed/);
  const after = connect({ host: proxy.host, port: proxy.port });
  await assert.rejects(once(after, 'connect'), { code: 'ECONNREFUSED' });
});

test('the opted-in relay passes 48 TLS pairs and refuses pair 49 before forwarding', { timeout: 12000 }, async (t) => {
  const { cert, key } = createCertificate('127.0.0.1');
  let forwarded = 0;
  const server = await target(t, createTlsServer({ cert, key }, (socket) => socket.pipe(socket)));
  server.on('connection', () => forwarded++);
  const proxy = await relay(t, server, { maxConnections: 48, allow48Connections: true, latencyMs: 8 });
  assert.equal(proxy.maxConnections, 48);
  async function secure() {
    const socket = connectTls({ host: proxy.host, port: proxy.port, ca: cert });
    socket.on('error', () => {});
    t.after(() => socket.destroy());
    await once(socket, 'secureConnect');
    assert.equal(socket.authorized, true);
    return socket;
  }
  const clients = [];
  for (let batch = 0; batch < 6; batch++) {
    clients.push(...await Promise.all(Array.from({ length: 8 }, () => secure())));
  }
  assert.equal(forwarded, 48);
  await assert.rejects(secure());
  assert.equal(forwarded, 48);
  const echo = once(clients.at(-1), 'data');
  clients.at(-1).write('capacity remains usable');
  assert.equal((await echo)[0].toString(), 'capacity remains usable');
});

test('supports the explicit IPv6 loopback address', { timeout: 5000 }, async (t) => {
  let server;
  try {
    server = await target(t, createServer((socket) => socket.pipe(socket)), '::1');
  } catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) return t.skip('IPv6 loopback is unavailable');
    throw error;
  }
  const proxy = await relay(t, server, { targetHost: '::1', listenHost: '::1' });
  assert.equal(proxy.host, '::1');
  const socket = await client(t, proxy);
  const echoed = once(socket, 'data');
  socket.write('local IPv6');
  assert.equal((await echoed)[0].toString(), 'local IPv6');
});

test('close cancels outstanding delay timers and discards queued traffic', { timeout: 5000 }, async (t) => {
  let bytesReceived = 0;
  const server = await target(t, createServer((socket) => {
    socket.on('data', (bytes) => { bytesReceived += bytes.length; });
  }));
  const proxy = await relay(t, server, { latencyMs: 5000 });
  const connected = once(server, 'connection');
  const socket = await client(t, proxy);
  await connected;
  socket.write('queued until the simulated delay ends');
  await sleep(25);
  const socketClosed = closed(socket);
  await proxy.close();
  await socketClosed;
  assert.equal(bytesReceived, 0);
});
