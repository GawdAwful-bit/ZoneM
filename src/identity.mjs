import { createHash, createPublicKey, sign, verify, timingSafeEqual } from 'node:crypto';

export const validName = (name) => typeof name === 'string' && /^[A-Za-z0-9_-]{2,24}$/.test(name);
export function identityId(publicKey) {
  return (
    'zm_' +
    createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex')
      .slice(0, 32)
  );
}

// Bind each signature to this TLS connection and its intended action. Neither
// a status response nor another server can supply the TLS exporter bytes.
function message(socket, frame) {
  if (!socket.encrypted) throw Error('Profile login requires TLS.');
  const channel = socket.exportKeyingMaterial(32, 'EXPORTER-ZoneM-profile-v1');
  return Buffer.concat([
    channel,
    Buffer.from(JSON.stringify([frame.type, frame.v, frame.build, frame.id, frame.name, frame.run])),
  ]);
}
export function authenticate(socket, frame, profile, password) {
  const { id, name, key } = profile;
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  const request = { ...frame, id, name, publicKey, password };
  request.signature = sign(null, message(socket, request), key).toString('base64');
  return request;
}
export function verifyProfile(socket, frame) {
  try {
    if (
      !socket.encrypted ||
      !validName(frame.name) ||
      typeof frame.publicKey !== 'string' ||
      frame.publicKey.length !== 60 ||
      typeof frame.signature !== 'string' ||
      frame.signature.length !== 88
    )
      return false;
    const bytes = Buffer.from(frame.publicKey, 'base64');
    if (bytes.length !== 44) return false;
    const key = createPublicKey({ key: bytes, type: 'spki', format: 'der' });
    return (
      key.asymmetricKeyType === 'ed25519' &&
      identityId(key) === frame.id &&
      verify(null, message(socket, frame), key, Buffer.from(frame.signature, 'base64'))
    );
  } catch {
    return false;
  }
}

export function matchesPassword(expected, supplied) {
  if (!expected) return true;
  if (typeof supplied !== 'string' || supplied.length > 128) return false;
  const digest = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(expected), digest(supplied));
}
