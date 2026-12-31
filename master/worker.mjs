import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { randomBytes, verify } from 'node:crypto';
import { isIP } from 'node:net';
import {
  certificate,
  MAX_BODY,
  MAX_LISTINGS,
  normalizeListing,
  publicIPv4,
  signatureAlgorithm,
  signedMessage,
  validNonce,
} from './directory.mjs';

const PEER_HEADER = 'x-zonem-peer';
const LISTING_TTL = 60_000;
const CHALLENGE_TTL = 15_000;
const REQUEST_WINDOW = 60_000;
const REQUESTS_PER_PEER = 120;
const MAX_PEERS = 2048;
const MAX_PEER_CHALLENGES = 8;
const MAX_HOST_LISTINGS = 16;
const ALARM_INTERVAL = 30_000;
const DAY = 86_400_000;
// Leave room below the Free plan's row-write quota for the budget row, expiry deletes and alarms.
const DAILY_MUTATIONS = 28_000;

function route(request) {
  const { pathname, search } = new URL(request.url);
  if (search) return null;
  if (request.method === 'GET' && pathname === '/v1/servers') return 'servers';
  if (request.method === 'POST') {
    if (pathname === '/v1/challenge') return 'challenge';
    if (pathname === '/v1/advertise') return 'advertise';
    if (pathname === '/v1/unlist') return 'unlist';
  }
  return null;
}

function reply(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request, env) {
    const action = route(request);
    if (!action) return reply({ error: 'Unknown directory route' }, 404);

    const peer = request.headers.get('cf-connecting-ip') ?? '';
    if (action !== 'servers' && !publicIPv4(peer)) {
      return reply({ error: 'A public IPv4 peer is required' }, 403);
    }

    const headers = new Headers();
    if (isIP(peer)) headers.set(PEER_HEADER, peer);
    const length = request.headers.get('content-length');
    if (length !== null) headers.set('content-length', length);
    try {
      const directory = env.DIRECTORY.get(env.DIRECTORY.idFromName('global'));
      return await directory.fetch(new Request(request, { headers }));
    } catch {
      return reply({ error: 'Directory request failed' }, 500);
    }
  },
};

async function readBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) {
    throw new HttpError(413, 'Request is too large');
  }
  if (!request.body) throw new HttpError(400, 'Invalid request JSON');
  const reader = request.body.getReader();
  const buffer = new Uint8Array(MAX_BODY);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > MAX_BODY) {
        await reader.cancel();
        throw new HttpError(413, 'Request is too large');
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const value = JSON.parse(decoder.decode(buffer.subarray(0, length)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    return value;
  } catch {
    throw new HttpError(400, 'Invalid request JSON');
  }
}

function verifyListing(action, body, peer) {
  if (typeof body.signature !== 'string' || !/^[A-Za-z0-9_-]{1,684}$/.test(body.signature)) {
    throw new HttpError(400, 'Invalid signature encoding');
  }
  let listing, cert, publicKey, algorithm;
  try {
    listing = normalizeListing(body.listing);
    cert = certificate(listing.caPem, peer);
    publicKey = cert.publicKey;
    algorithm = signatureAlgorithm(publicKey);
  } catch {
    throw new HttpError(400, 'Invalid listing or game certificate');
  }
  let valid = false;
  try {
    valid = verify(
      algorithm,
      signedMessage(action, body.nonce, listing),
      publicKey,
      Buffer.from(body.signature, 'base64url'),
    );
  } catch {
    // Some key types reject malformed signatures before comparing them.
  }
  if (!valid) throw new HttpError(403, 'Game certificate signature verification failed');
  return {
    listing: { ...listing, host: peer },
    fingerprint: cert.fingerprint256,
    validUntil: Date.parse(cert.validTo),
  };
}

export class ZoneMDirectory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.peers = new Map();
    this.nextPeerSweep = 0;
    this.alarmPending = null;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS listings (
      endpoint TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, fingerprint TEXT NOT NULL, listing TEXT NOT NULL
    ) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS write_budget (
      id INTEGER PRIMARY KEY CHECK (id = 1), day INTEGER NOT NULL, mutations INTEGER NOT NULL
    ) WITHOUT ROWID`);
    this.listings = new Map();
    for (const row of this.sql.exec('SELECT endpoint, expires_at, fingerprint, listing FROM listings')) {
      this.listings.set(row.endpoint, {
        expiresAt: row.expires_at,
        fingerprint: row.fingerprint,
        listing: JSON.parse(row.listing),
      });
    }
    this.budget = this.sql.exec('SELECT day, mutations FROM write_budget WHERE id = 1').toArray()[0];
  }

  #peerState(peer, now) {
    if (now >= this.nextPeerSweep) {
      this.nextPeerSweep = now + 5000;
      for (const [address, state] of this.peers) {
        for (const [nonce, expiresAt] of state.challenges) {
          if (expiresAt <= now) state.challenges.delete(nonce);
        }
        if (state.expiresAt <= now && !state.challenges.size) this.peers.delete(address);
      }
    }
    let state = this.peers.get(peer);
    if (!state || state.expiresAt <= now) {
      if (!state && this.peers.size >= MAX_PEERS) throw new HttpError(429, 'Directory is busy');
      state = { expiresAt: now + REQUEST_WINDOW, requests: 0, challenges: state?.challenges ?? new Map() };
      this.peers.set(peer, state);
    }
    if (++state.requests > REQUESTS_PER_PEER) throw new HttpError(429, 'Request limit exceeded');
    return state;
  }

  #prune(now) {
    for (const [endpoint, row] of this.listings) {
      if (row.expiresAt > now) continue;
      this.sql.exec('DELETE FROM listings WHERE endpoint = ?', endpoint);
      this.listings.delete(endpoint);
    }
  }

  #mutate(now, write) {
    const day = Math.floor(now / DAY);
    const mutations = (this.budget?.day === day ? this.budget.mutations : 0) + 1;
    if (mutations > DAILY_MUTATIONS) throw new HttpError(429, 'Daily listing update limit reached');
    this.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO write_budget (id, day, mutations) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET day = excluded.day, mutations = excluded.mutations`,
        day,
        mutations,
      );
      write();
    });
    this.budget = { day, mutations };
  }

  #ensureAlarm() {
    this.alarmPending ??= (async () => {
      if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(Date.now() + ALARM_INTERVAL);
    })().catch((error) => {
      this.alarmPending = null;
      throw error;
    });
    return this.alarmPending;
  }

  async alarm() {
    this.alarmPending = null;
    this.#prune(Date.now());
    if (this.listings.size) await this.#ensureAlarm();
  }

  async fetch(request) {
    try {
      const action = route(request);
      if (!action) throw new HttpError(404, 'Unknown directory route');
      const peer = request.headers.get(PEER_HEADER) ?? '';
      if (action !== 'servers' && !publicIPv4(peer))
        throw new HttpError(403, 'A public IPv4 peer is required');
      const now = Date.now();
      const state = this.#peerState(peer, now);
      if (action === 'servers') {
        const visible = [];
        for (const row of this.listings.values()) if (row.expiresAt > now) visible.push(row.listing);
        return reply(visible);
      }

      const body = await readBody(request);
      const receivedAt = Date.now();
      if (action === 'challenge') {
        for (const [nonce, expiresAt] of state.challenges) {
          if (expiresAt <= receivedAt) state.challenges.delete(nonce);
        }
        if (state.challenges.size >= MAX_PEER_CHALLENGES)
          throw new HttpError(429, 'Too many outstanding challenges');
        const nonce = randomBytes(32).toString('base64url');
        state.challenges.set(nonce, receivedAt + CHALLENGE_TTL);
        return reply({ nonce });
      }

      const expiresAt = validNonce(body.nonce) && state.challenges.get(body.nonce);
      if (!expiresAt || expiresAt <= receivedAt)
        throw new HttpError(403, 'Missing, expired or used challenge');
      state.challenges.delete(body.nonce);
      const record = verifyListing(action, body, peer);
      this.#writeListing(action, record, receivedAt);
      if (action === 'advertise') await this.#ensureAlarm();
      return reply({ ok: true });
    } catch (error) {
      if (error instanceof HttpError) return reply({ error: error.message }, error.status);
      return reply({ error: 'Directory request failed' }, 500);
    }
  }

  #writeListing(action, { listing, fingerprint, validUntil }, now) {
    this.#prune(now);
    const endpoint = `${listing.host}:${listing.port}`;
    const previous = this.listings.get(endpoint);
    if (previous && previous.fingerprint !== fingerprint) {
      throw new HttpError(409, 'Endpoint is listed under a different game certificate');
    }
    if (action === 'unlist') {
      if (previous) {
        this.#mutate(now, () => this.sql.exec('DELETE FROM listings WHERE endpoint = ?', endpoint));
        this.listings.delete(endpoint);
      }
      return;
    }
    if (
      !previous &&
      (this.listings.size >= MAX_LISTINGS ||
        [...this.listings.values()].filter((row) => row.listing.host === listing.host).length >=
          MAX_HOST_LISTINGS)
    ) {
      throw new HttpError(429, 'Listing limit reached');
    }
    const expiresAt = Math.min(now + LISTING_TTL, validUntil);
    this.#mutate(now, () =>
      this.sql.exec(
        `INSERT INTO listings (endpoint, expires_at, fingerprint, listing)
      VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET expires_at = excluded.expires_at,
      fingerprint = excluded.fingerprint, listing = excluded.listing`,
        endpoint,
        expiresAt,
        fingerprint,
        JSON.stringify(listing),
      ),
    );
    this.listings.set(endpoint, { expiresAt, fingerprint, listing });
  }
}
