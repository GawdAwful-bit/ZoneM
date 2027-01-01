const path = '/v1/servers';
const key = 'listings';
export const ttlMs = 90_000;
export const maxListings = 128;
export const maxPerHost = 4;
const maxBodyBytes = 512;
const privateSuffixes = new Set([
  'alt', 'arpa', 'corp', 'example', 'home', 'internal', 'intranet', 'invalid', 'lan', 'local', 'localdomain',
  'localhost', 'onion', 'private', 'test',
]);

export function publicIPv4(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return false;
  const octets = value.split('.').map(Number);
  if (octets.some(octet => octet > 255)) return false;
  const [a, b, c] = octets;
  // Exclude private, shared, loopback, link-local, documentation, benchmark,
  // reserved and multicast addresses. Accept canonical IPv4 unicast only.
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

export function validModsUrl(value) {
  if (typeof value !== 'string' || value.length > 320 || /[^\x21-\x7e]/.test(value)) return false;
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(\/[a-z0-9._~/-]+)$/i.exec(value);
  if (!match || match[2].includes('//') || !match[2].endsWith('.json') || match[2].split('/').some(part => part === '.' || part === '..')) return false;
  const host = match[1].toLowerCase();
  const labels = host.split('.');
  const suffix = labels.at(-1);
  return host.length <= 253 && labels.length >= 2 && /^[a-z]/.test(suffix) && !privateSuffixes.has(suffix) &&
    host !== 'home.arpa' && !host.endsWith('.home.arpa') &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function validateListing(payload, source) {
  if (!publicIPv4(source) || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
      typeof payload.name !== 'string' || !Number.isInteger(payload.port) || payload.port < 1 || payload.port > 65535)
    return;
  const name = payload.name.trim();
  if (!/^[A-Za-z0-9 _.-]{2,48}$/.test(name)) return;
  const endpoint = { name, host: source, port: payload.port };
  if (Object.hasOwn(payload, 'mods')) {
    if (!validModsUrl(payload.mods)) return;
    endpoint.mods = payload.mods;
  }
  return endpoint;
}

const live = (entries, now) => entries.filter(({ expiresAt }) => expiresAt > now);

export function listServers(entries, now) {
  return live(entries, now).map(({ name, host, port, mods }) => ({ name, host, port, ...(mods !== undefined && { mods }) }));
}

export function advertise(entries, endpoint, now) {
  const next = live(entries, now);
  const index = next.findIndex(({ host, port }) => host === endpoint.host && port === endpoint.port);
  const entry = { ...endpoint, expiresAt: now + ttlMs };
  if (index !== -1) next[index] = entry;
  else {
    if (next.length >= maxListings || next.filter(({ host }) => host === endpoint.host).length >= maxPerHost) return;
    next.push(entry);
  }
  return next;
}

const noStore = { 'Cache-Control': 'no-store' };
const error = (code, status, headers) => Response.json({ error: code }, { status, headers: { ...noStore, ...headers } });

async function readListing(request, source) {
  if (!request.body) return { response: error('invalid_listing', 400) };
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        return { response: error('body_too_large', 413) };
      }
      bytes.set(value, length);
      length += value.length;
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    const endpoint = validateListing(input, source);
    if (endpoint) return { endpoint };
  } catch {
    return { response: error('invalid_listing', 400) };
  } finally {
    reader.releaseLock();
  }
  return { response: error('invalid_listing', 400) };
}

export class Directory {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    if (request.method === 'GET') {
      const entries = this.storage.kv.get(key) ?? [];
      return Response.json(listServers(entries, Date.now()), { headers: noStore });
    }

    // The public Worker sends only a validated endpoint to this private object.
    const endpoint = await request.json();
    const stored = this.storage.transactionSync(() => {
      const entries = this.storage.kv.get(key) ?? [];
      const next = advertise(entries, endpoint, Date.now());
      if (!next) return false;
      this.storage.kv.put(key, next);
      return true;
    });
    if (!stored) return error('directory_full', 429, { 'Retry-After': '30' });
    return new Response(null, { status: 204, headers: noStore });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== 'https:') return error('https_required', 403);
    if (url.pathname !== path) return error('not_found', 404);
    const method = request.method;
    if (method !== 'GET' && method !== 'POST') return error('method_not_allowed', 405, { Allow: 'GET, POST' });

    let body;
    if (method === 'POST') {
      const source = request.headers.get('CF-Connecting-IP');
      if (!publicIPv4(source)) return error('public_ipv4_required', 403);
      if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
        return error('json_required', 415);
      const { endpoint, response } = await readListing(request, source);
      if (response) return response;
      body = JSON.stringify(endpoint);
    }

    const directory = env.DIRECTORY.get(env.DIRECTORY.idFromName('servers-v1'));
    return directory.fetch(new Request(url, { method, body }));
  },
};
