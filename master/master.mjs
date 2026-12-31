import { randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCertificate } from '../dedicated/certificate.mjs';
import {
  certificate,
  directory,
  directoryHost,
  MAX_BODY,
  MAX_LISTINGS,
  normalizeListing,
  publicIPv4,
  signatureAlgorithm,
  signedMessage,
  validNonce,
  validPort,
} from './directory.mjs';

const DEFAULT_PORT = 25371;
const LISTING_TTL = 60_000;
const CHALLENGE_TTL = 15_000;
const REQUEST_WINDOW = 60_000;
const REQUESTS_PER_WINDOW = 120;
const MAX_PEERS = 2048;
const MAX_CHALLENGES_PER_PEER = 8;
const MAX_LISTINGS_PER_HOST = 16;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(res, status, value) {
  const json = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  res.end(json);
}

async function readBody(req) {
  if (Number(req.headers['content-length']) > MAX_BODY) throw new HttpError(413, 'Request is too large');
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_BODY) throw new HttpError(413, 'Request is too large');
    chunks.push(chunk);
  }
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    const body = JSON.parse(utf8.decode(Buffer.concat(chunks)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid request JSON');
  }
}

function removeExpired(entries, now) {
  for (const [key, value] of entries) if (value.expiresAt <= now) entries.delete(key);
}

function signedListing(body, action, host) {
  if (typeof body.signature !== 'string' || !/^[A-Za-z0-9_-]{1,684}$/.test(body.signature)) {
    throw new HttpError(400, 'Invalid signature encoding');
  }
  let listing, cert, key, algorithm;
  try {
    listing = normalizeListing(body.listing);
    cert = certificate(listing.caPem, host);
    key = cert.publicKey;
    algorithm = signatureAlgorithm(key);
  } catch {
    throw new HttpError(400, 'Invalid listing or game certificate');
  }
  const signature = Buffer.from(body.signature, 'base64url');
  let verified = false;
  try {
    verified = verify(algorithm, signedMessage(action, body.nonce, listing), key, signature);
  } catch {
    // Verification APIs can reject malformed signatures before comparing them.
  }
  if (!verified) {
    throw new HttpError(403, 'Game certificate signature verification failed');
  }
  return { listing, cert };
}

export async function startMaster({
  host = '0.0.0.0',
  port = DEFAULT_PORT,
  publicHost,
  cert,
  key,
  listingTtlMs = LISTING_TTL,
}) {
  if (
    !directoryHost(publicHost) ||
    (port !== 0 && !validPort(port)) ||
    !Number.isInteger(listingTtlMs) ||
    listingTtlMs < 1 ||
    listingTtlMs > LISTING_TTL
  ) {
    throw Error('Invalid master host, port or listing lifetime');
  }
  const peers = new Map();
  const listings = new Map();

  async function handle(req, res) {
    const peer = req.socket.remoteAddress?.replace(/^::ffff:/i, '') ?? '';
    const now = performance.now();
    let state = peers.get(peer);
    if (!state || state.expiresAt <= now) {
      if (!state && peers.size >= MAX_PEERS) throw new HttpError(429, 'Directory is busy');
      state = { expiresAt: now + REQUEST_WINDOW, requests: 0, challenges: state?.challenges ?? new Map() };
      peers.set(peer, state);
    }
    if (++state.requests > REQUESTS_PER_WINDOW) throw new HttpError(429, 'Request limit exceeded');

    if (req.method === 'GET' && req.url === '/v1/servers') {
      removeExpired(listings, now);
      reply(
        res,
        200,
        [...listings.values()].map((entry) => entry.listing),
      );
      return;
    }
    const action = req.url?.slice(4);
    if (
      req.method !== 'POST' ||
      !['challenge', 'advertise', 'unlist'].includes(action) ||
      req.url !== `/v1/${action}`
    ) {
      throw new HttpError(404, 'Unknown directory route');
    }
    // Only the immediate TLS peer can establish an advertised address.
    const loopback = peer === '::1' || /^127\./.test(peer);
    const advertisedHost = loopback ? publicHost : peer;
    if (!loopback && !publicIPv4(advertisedHost)) throw new HttpError(403, 'A public IPv4 peer is required');
    const body = await readBody(req);
    const receivedAt = performance.now();
    if (action === 'challenge') {
      removeExpired(state.challenges, receivedAt);
      if (state.challenges.size >= MAX_CHALLENGES_PER_PEER)
        throw new HttpError(429, 'Too many outstanding challenges');
      const nonce = randomBytes(32).toString('base64url');
      state.challenges.set(nonce, { expiresAt: receivedAt + CHALLENGE_TTL });
      reply(res, 200, { nonce });
      return;
    }

    const challenge = validNonce(body.nonce) && state.challenges.get(body.nonce);
    if (!challenge || challenge.expiresAt <= receivedAt)
      throw new HttpError(403, 'Missing, expired or used challenge');
    state.challenges.delete(body.nonce);
    const { listing, cert } = signedListing(body, action, advertisedHost);
    const endpoint = `${advertisedHost}:${listing.port}`;
    removeExpired(listings, receivedAt);
    const previous = listings.get(endpoint);
    if (previous && previous.fingerprint !== cert.fingerprint256) {
      throw new HttpError(409, 'Endpoint is listed under a different game certificate');
    }

    if (action === 'unlist') {
      listings.delete(endpoint);
    } else {
      if (
        !previous &&
        (listings.size >= MAX_LISTINGS ||
          [...listings.values()].filter((entry) => entry.listing.host === advertisedHost).length >=
            MAX_LISTINGS_PER_HOST)
      ) {
        throw new HttpError(429, 'Listing limit reached');
      }
      listings.set(endpoint, {
        listing: { ...listing, host: advertisedHost },
        fingerprint: cert.fingerprint256,
        expiresAt: receivedAt + Math.min(listingTtlMs, cert.validToDate.getTime() - Date.now()),
      });
    }
    reply(res, 200, { ok: true });
  }

  const server = createServer(
    {
      cert,
      key,
      minVersion: 'TLSv1.2',
      handshakeTimeout: 5000,
      maxHeaderSize: 8192,
      headersTimeout: 5000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
    },
    (req, res) => {
      handle(req, res).catch((error) => {
        if (res.destroyed) return;
        if (error instanceof HttpError) reply(res, error.status, { error: error.message });
        else reply(res, 500, { error: 'Directory request failed' });
      });
    },
  );
  server.maxConnections = 256;
  server.setTimeout(5000, (socket) => socket.destroy());
  server.listen({ host, port });
  await once(server, 'listening');
  const sweep = setInterval(() => {
    const now = performance.now();
    removeExpired(listings, now);
    for (const [peer, state] of peers) {
      removeExpired(state.challenges, now);
      if (state.expiresAt <= now && !state.challenges.size) peers.delete(peer);
    }
  }, 1000).unref();
  let closing;
  return {
    port: server.address().port,
    close() {
      if (!closing) {
        clearInterval(sweep);
        closing = new Promise((done, fail) => server.close((error) => (error ? fail(error) : done())));
        server.closeAllConnections();
      }
      return closing;
    },
  };
}

function setup(folder, publicHost, port) {
  if (!directoryHost(publicHost) || !validPort(port)) {
    throw Error('Usage: node master.mjs setup <publicIPv4> [port]; use 127.0.0.1 only for local tests.');
  }
  const state = join(folder, 'master-data');
  const descriptor = join(folder, 'ZoneM-directory.json');
  const local = join(folder, 'ZoneM-local.json');
  const serverConfig = join(folder, 'server.cfg');
  if ([state, descriptor, local, serverConfig].some(existsSync)) {
    throw Error('Directory setup already exists. Use a fresh folder.');
  }
  const { cert, key } = createCertificate(publicHost);
  const profile = directory({ type: 'zonem-directory', v: 1, host: publicHost, port, caPem: cert });
  const json = (obj) => JSON.stringify(obj, null, 2) + '\n';
  mkdirSync(state, { mode: 0o700 });
  const created = [];
  const write = (path, data) => {
    writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
    created.push(path);
  };
  try {
    write(join(state, 'directory-cert.pem'), cert);
    write(join(state, 'directory-key.pem'), key);
    write(descriptor, json(profile));
    write(local, json({ ...profile, host: '127.0.0.1' }));
    write(serverConfig, `port=${port}\n`);
    write(join(state, 'config.json'), json({ publicHost }));
  } catch (error) {
    for (const file of created) unlinkSync(file);
    rmdirSync(state);
    throw error;
  }
  console.log('Directory setup complete. Start with start.bat. Share ZoneM-directory.json with players.');
}

async function main(folder, [command, publicHost, portValue]) {
  if (command === 'setup') {
    const port = portValue === undefined ? DEFAULT_PORT : /^\d+$/.test(portValue) ? Number(portValue) : NaN;
    setup(folder, publicHost, port);
    return;
  }
  if (command !== undefined && !['start', 'stop'].includes(command))
    throw Error('Usage: node master.mjs [start | stop | setup <publicIPv4> [port]]');
  const state = join(folder, 'master-data');
  const settings = join(state, 'config.json');
  if (!existsSync(settings)) throw Error('Run node master.mjs setup <publicIPv4> [port] first.');
  const stopFile = join(state, 'stop-request');
  if (command === 'stop') {
    writeFileSync(stopFile, 'stop');
    console.log('Stop requested for the ZoneM directory in this folder.');
    return;
  }
  const config = JSON.parse(readFileSync(settings, 'utf8'));
  const port = Number(/^\s*port\s*=\s*(\d+)\s*$/.exec(readFileSync(join(folder, 'server.cfg'), 'utf8'))?.[1]);
  if (!validPort(port)) throw Error('Invalid master server.cfg. Set port to a whole number from 1 to 65535.');
  const server = await startMaster({
    port,
    publicHost: config.publicHost,
    cert: readFileSync(join(state, 'directory-cert.pem')),
    key: readFileSync(join(state, 'directory-key.pem')),
  });
  console.log(`ZoneM master directory listening on 0.0.0.0:${server.port}`);
  if (existsSync(stopFile)) unlinkSync(stopFile);
  const timer = setInterval(() => {
    if (existsSync(stopFile)) stop();
  }, 750);
  function stop() {
    clearInterval(timer);
    if (existsSync(stopFile)) unlinkSync(stopFile);
    server.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  main(dirname(script), process.argv.slice(2)).catch((error) => {
    console.error(`Cannot run master directory: ${error.message}`);
    process.exitCode = 1;
  });
}
