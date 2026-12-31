import { createPrivateKey, sign, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';

export const MAX_LISTINGS = 256;
export const MAX_BODY = 12 * 1024;
export const defaultDirectory = Object.freeze({
  type: 'zonem-directory',
  v: 1,
  host: 'zonem-directory.zonem-services.workers.dev',
  port: 443,
});
const MAX_LIST_BODY = 2 * 1024 * 1024;
const REQUEST_TIMEOUT = 5000;

// IANA special-purpose ranges, plus the multicast and reserved ranges.
const special = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
];
const ipNumber = (ip) => ip.split('.').reduce((value, part) => value * 256 + Number(part), 0);
const specialPrefixes = special.map(([ip, bits]) => [ipNumber(ip) >>> (32 - bits), 32 - bits]);

export function publicIPv4(ip) {
  if (typeof ip !== 'string' || !isIPv4(ip)) return false;
  const value = ipNumber(ip);
  return !specialPrefixes.some(([prefix, shift]) => value >>> shift === prefix);
}

export const directoryHost = (value) => value === '127.0.0.1' || publicIPv4(value);
export const validPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;

export function certificate(value, host) {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(value.trim())
  ) {
    throw Error('Expected one PEM certificate');
  }
  const cert = new X509Certificate(value);
  const now = Date.now();
  if (
    !(now >= Date.parse(cert.validFrom) && now < Date.parse(cert.validTo)) ||
    (host && !cert.checkIP(host))
  ) {
    throw Error('Certificate validity or IP subject alternative name does not match');
  }
  return cert;
}

export function directory(obj) {
  const { type, v, host, port, caPem } = obj ?? {};
  if (
    type === 'zonem-directory' &&
    v === 1 &&
    port === 443 &&
    caPem === undefined &&
    typeof host === 'string' &&
    /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.workers\.dev$/.test(host)
  ) {
    return { type, v, host, port };
  }
  if (type !== 'zonem-directory' || v !== 1 || !directoryHost(host) || !validPort(port)) {
    throw Error('Invalid ZoneM directory descriptor');
  }
  return { type, v, host, port, caPem: certificate(caPem, host).toString() };
}

function text(value, label, maxBytes, required = false) {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value) > maxBytes ||
    (required && !value.trim()) ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(value)
  ) {
    throw Error(`Invalid listing ${label}`);
  }
  return value;
}

export function normalizeListing(obj) {
  const { name, port, caPem, description, region, tags, mods, build, map, online, maxPlayers, password } =
    obj ?? {};
  if (
    !validPort(port) ||
    !Number.isInteger(maxPlayers) ||
    maxPlayers < 1 ||
    maxPlayers > 10000 ||
    !Number.isInteger(online) ||
    online < 0 ||
    online > maxPlayers ||
    typeof password !== 'boolean'
  ) {
    throw Error('Invalid listing port, player counts or password flag');
  }
  return {
    name: text(name, 'name', 320, true),
    port,
    caPem: certificate(caPem).toString(),
    description: text(description, 'description', 768),
    region: text(region, 'region', 96),
    tags: text(tags, 'tags', 256),
    mods: text(mods, 'mods', 512),
    build: text(build, 'build', 96, true),
    map: text(map, 'map', 128, true),
    online,
    maxPlayers,
    password,
  };
}

export const validNonce = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function signedMessage(action, nonce, listing) {
  return Buffer.from(JSON.stringify(['ZoneM directory v1', action, nonce, listing]));
}

export function signatureAlgorithm(key) {
  switch (key.asymmetricKeyType) {
    case 'rsa':
    case 'rsa-pss': {
      const size = key.asymmetricKeyDetails.modulusLength;
      if (size >= 2048 && size <= 4096) return 'sha256';
      break;
    }
    case 'ec':
      if (['prime256v1', 'secp384r1', 'secp521r1'].includes(key.asymmetricKeyDetails.namedCurve))
        return 'sha256';
      break;
    case 'ed25519':
    case 'ed448':
      return null;
  }
  throw Error('Unsupported directory signing key');
}

function jsonRequest(descriptor, path, method, body, maxBytes, signal) {
  return new Promise((resolve, reject) => {
    const payload = body && Buffer.from(JSON.stringify(body));
    if (payload?.length > MAX_BODY) throw Error('Directory request is too large');
    const req = request(
      {
        hostname: descriptor.host,
        port: descriptor.port,
        family: 4,
        path,
        method,
        ca: descriptor.caPem,
        rejectUnauthorized: true,
        agent: false,
        signal,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
      },
      (res) => {
        res.on('error', reject);
        if (res.statusCode !== 200) {
          reject(
            Object.assign(Error(`Directory returned HTTP ${res.statusCode}`), { status: res.statusCode }),
          );
          res.destroy();
          return;
        }
        let size = 0;
        const chunks = [];
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy(Error('Directory response is too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(Error('Directory returned invalid JSON'));
          }
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function change(action, descriptor, obj, keyPem) {
  const target = directory(descriptor);
  const listing = normalizeListing(obj);
  const key = createPrivateKey(keyPem);
  const algorithm = signatureAlgorithm(key);
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
  const challenge = await jsonRequest(target, '/v1/challenge', 'POST', {}, 1024, signal);
  if (!validNonce(challenge?.nonce)) throw Error('Directory returned an invalid challenge');
  const { nonce } = challenge;
  const signature = sign(algorithm, signedMessage(action, nonce, listing), key).toString('base64url');
  const reply = await jsonRequest(
    target,
    `/v1/${action}`,
    'POST',
    { listing, nonce, signature },
    1024,
    signal,
  );
  if (reply?.ok !== true) throw Error('Directory did not acknowledge the request');
}

export function advertise(descriptor, listing, keyPem) {
  return change('advertise', descriptor, listing, keyPem);
}

export function unlist(descriptor, listing, keyPem) {
  return change('unlist', descriptor, listing, keyPem);
}

export async function listServers(descriptor) {
  const result = await jsonRequest(
    directory(descriptor),
    '/v1/servers',
    'GET',
    null,
    MAX_LIST_BODY,
    AbortSignal.timeout(REQUEST_TIMEOUT),
  );
  if (!Array.isArray(result) || result.length > MAX_LISTINGS)
    throw Error('Invalid directory listing response');
  return result.map((item) => {
    const host = item?.host;
    if (!publicIPv4(host) && !(descriptor.host === '127.0.0.1' && host === '127.0.0.1'))
      throw Error('Invalid listed IPv4 address');
    const listing = normalizeListing(item);
    certificate(listing.caPem, host);
    return { ...listing, host };
  });
}
