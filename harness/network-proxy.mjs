import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { performance } from 'node:perf_hooks';

const HIGH_WATER = 16 * 1024;
const QUEUE_BYTES = 64 * 1024;
const QUEUE_CHUNKS = 64;
const CONNECT_TIMEOUT_MS = 5000;

function loopback(value, label) {
  if (value === 'localhost') return '127.0.0.1';
  if (value === '127.0.0.1' || value === '::1') return value;
  throw new RangeError(`${label} must be localhost, 127.0.0.1 or ::1.`);
}

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(`${label} must be an integer from ${min} to ${max}.`);
  return value;
}

// Each direction has its own FIFO and rate budget. A queue entry keeps its
// arrival time even when writes are split into smaller bandwidth quanta.
function direction(source, destination, latency, rate) {
  const quantum = rate ? Math.max(1, Math.min(HIGH_WATER, Math.floor(rate / 50))) : HIGH_WATER;
  const queue = [];
  let queued = 0;
  let lastWrite = 0;
  let timer;
  let blocked = false;
  let ended = false;
  let stopped = false;

  function regulate() {
    if (ended || stopped) return;
    if (blocked || queued >= QUEUE_BYTES || queue.length >= QUEUE_CHUNKS) source.pause();
    else source.resume();
  }

  function pump() {
    if (stopped || blocked || timer !== undefined) return;
    while (queue.length) {
      const next = queue[0];
      const size = Math.min(quantum, next.bytes.length - next.offset);
      const deadline = rate ? Math.max(next.readyAt, lastWrite) + size * 1000 / rate : next.readyAt;
      const now = performance.now();
      if (now < deadline) {
        timer = setTimeout(() => {
          timer = undefined;
          pump();
        }, Math.ceil(deadline - now));
        return;
      }

      const start = next.offset;
      next.offset += size;
      queued -= size;
      if (next.offset === next.bytes.length) queue.shift();
      lastWrite = now;
      if (!destination.write(next.bytes.subarray(start, start + size))) {
        blocked = true;
        source.pause();
        return;
      }
      regulate();
    }
    if (ended) destination.end();
  }

  source.on('data', (bytes) => {
    if (stopped || !bytes.length) return;
    queue.push({ bytes, offset: 0, readyAt: performance.now() + latency });
    queued += bytes.length;
    regulate();
    pump();
  });
  source.once('end', () => {
    ended = true;
    pump();
  });
  destination.on('drain', () => {
    if (stopped) return;
    blocked = false;
    regulate();
    pump();
  });

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      queue.length = 0;
      source.pause();
    },
  };
}

function connection(client, targetHost, targetPort, latency, rate, released) {
  const target = createConnection({
    host: targetHost, port: targetPort, allowHalfOpen: true, highWaterMark: HIGH_WATER,
  });
  target.pause();
  client.setNoDelay();
  target.setNoDelay();
  const closed = Promise.withResolvers();
  let links = [];
  let openSockets = 2;
  let stopped = false;
  const connectTimer = setTimeout(stop, CONNECT_TIMEOUT_MS);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(connectTimer);
    for (const link of links) link.stop();
    client.destroy();
    target.destroy();
  }

  for (const socket of [client, target]) {
    socket.on('error', stop);
    socket.once('close', (hadError) => {
      // A normal half-close can finish before the other FIFO delivers its
      // queued bytes. Only tear down early for a failed or incomplete close.
      if (hadError || !socket.readableEnded || !socket.writableFinished) stop();
      if (--openSockets === 0) {
        stop();
        released();
        closed.resolve();
      }
    });
  }

  target.once('connect', () => {
    clearTimeout(connectTimer);
    if (stopped) return;
    links = [direction(client, target, latency, rate), direction(target, client, latency, rate)];
    client.resume();
    target.resume();
  });
  return { stop, closed: closed.promise };
}

/**
 * Listen exclusively on loopback and forward raw TCP to a fixed loopback target.
 * Latency is in milliseconds per direction. bytesPerSecond is per connection
 * and direction, with 0 for unlimited.
 * The 48-connection test tier requires an explicit opt-in.
 */
export async function startNetworkProxy({
  targetPort, targetHost = '127.0.0.1', listenPort = 0, listenHost = '127.0.0.1',
  latencyMs = 0, bytesPerSecond = 0, maxConnections = 8, allow48Connections = false,
} = {}) {
  targetHost = loopback(targetHost, 'Target host');
  listenHost = loopback(listenHost, 'Listener host');
  integer(targetPort, 1, 65535, 'Target port');
  integer(listenPort, 0, 65535, 'Listener port');
  integer(latencyMs, 0, 5000, 'Latency');
  integer(bytesPerSecond, 0, 100_000_000, 'Bandwidth');
  if (typeof allow48Connections !== 'boolean') throw new TypeError('allow48Connections must be a boolean.');
  if (allow48Connections) {
    if (maxConnections !== 48) throw new RangeError('allow48Connections requires a connection limit of exactly 48.');
  } else integer(maxConnections, 1, 32, 'Connection limit');
  if (targetHost === listenHost && targetPort === listenPort) throw new Error('Proxy cannot target its own listener.');

  const pairs = new Set();
  let outage;
  let closing;
  let listenerError;
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true, highWaterMark: HIGH_WATER }, (client) => {
    if (closing || outage || pairs.size >= maxConnections) {
      client.destroy();
      return;
    }
    const pair = connection(client, targetHost, targetPort, latencyMs, bytesPerSecond, () => pairs.delete(pair));
    pairs.add(pair);
  });

  function close() {
    if (closing) return closing;
    const closed = Promise.withResolvers();
    closing = closed.promise;
    outage?.finish(false);
    const pending = [...pairs];
    for (const pair of pending) pair.stop();
    const listenerClosed = new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    Promise.all([listenerClosed, ...pending.map(({ closed }) => closed)]).then(
      () => listenerError ? closed.reject(listenerError) : closed.resolve(),
      closed.reject,
    );
    return closing;
  }

  await once(server.listen({ host: listenHost, port: listenPort }), 'listening');
  server.on('error', (error) => {
    listenerError ??= error;
    void close().catch(() => {});
  });
  const { port } = server.address();
  if (targetHost === listenHost && targetPort === port) {
    await close();
    throw new Error('Proxy cannot target its own listener.');
  }

  async function disconnectFor(durationMs) {
    integer(durationMs, 1, 30_000, 'Outage duration');
    if (closing) throw new Error('Proxy is closed.');
    if (outage) throw new Error('A proxy outage is already in progress.');
    const resumed = Promise.withResolvers();
    const timer = setTimeout(() => outage.finish(true), durationMs);
    outage = {
      finish(reopened) {
        clearTimeout(timer);
        outage = undefined;
        resumed.resolve(reopened);
      },
    };
    for (const pair of pairs) pair.stop();
    return resumed.promise;
  }

  return Object.freeze({ host: listenHost, port, maxConnections, disconnectFor, close });
}
