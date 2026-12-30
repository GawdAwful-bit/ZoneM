import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isIP } from 'node:net';

function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  const length = body.length;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

const sequence = (...parts) => der(0x30, ...parts);
const oid = (...bytes) => der(0x06, Buffer.from(bytes));

function ipBytes(host) {
  if (isIP(host) === 4) return Buffer.from(host.split('.').map(Number));
  // URL normalizes IPv4-mapped addresses to hex and compresses zero groups.
  const [left, right] = new URL(`http://[${host}]`).hostname.slice(1, -1).split('::');
  const groups = (side) => (side ? side.split(':') : []);
  const leading = groups(left);
  const trailing = groups(right);
  const words = [...leading, ...Array(8 - leading.length - trailing.length).fill('0'), ...trailing];
  const result = Buffer.alloc(16);
  words.forEach((word, index) => result.writeUInt16BE(Number.parseInt(word, 16), index * 2));
  return result;
}

function certificateTime(date) {
  const time = date
    .toISOString()
    .replace(/[-:T]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(time.slice(2))) : der(0x18, Buffer.from(time));
}

export function createCertificate(host) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signatureAlgorithm = sequence(oid(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 1, 11), der(0x05));
  const name = sequence(
    der(0x31, sequence(oid(0x55, 4, 3), der(0x0c, Buffer.from('ZoneM private playtest')))),
  );
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const now = Date.now();
  const day = 86400000;
  const loopback = der(0x87, ipBytes('127.0.0.1'));
  const names = [loopback];
  if (host !== '127.0.0.1') {
    names.push(isIP(host) ? der(0x87, ipBytes(host)) : der(0x82, Buffer.from(host, 'ascii')));
  }
  const extensions = sequence(
    sequence(oid(0x55, 0x1d, 17), der(0x04, sequence(...names))),
    sequence(oid(0x55, 0x1d, 37), der(0x04, sequence(oid(0x2b, 6, 1, 5, 5, 7, 3, 1)))),
  );
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    signatureAlgorithm,
    name,
    sequence(certificateTime(new Date(now - day)), certificateTime(new Date(now + 365 * day))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions),
  );
  const cert = sequence(
    tbs,
    signatureAlgorithm,
    der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)),
  );
  const encoded = cert
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${encoded}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
