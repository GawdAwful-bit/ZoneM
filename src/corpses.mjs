export const MAX_CORPSE_ROWS = 64;
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const tokenPattern = /^[A-Za-z0-9_-]{1,96}$/;
const sectionPattern = /^[A-Za-z0-9_.-]{1,96}$/;
const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const integer = /^(?:0|[1-9]\d*)$/;

const validId = (value) => typeof value === 'string' && value !== '-' && idPattern.test(value);
const validToken = (value) => typeof value === 'string' && value !== '-' && tokenPattern.test(value);
const validTime = (value) => Number.isFinite(value) && value >= 0;
const validPoint = (point) => point && [point.x, point.y, point.z].every(Number.isFinite);
const sequence = (value) => Number.isSafeInteger(value) && value > 0;

function readLine(text) {
  if (typeof text !== 'string' || text.length > 16384 || !text.endsWith('\n')) return;
  const line = text.slice(0, text.endsWith('\r\n') ? -2 : -1);
  if (/[\r\n]/.test(line)) return;
  const fields = line.split(' ');
  if (fields.length < 2 || !integer.test(fields[0]) || !sequence(Number(fields[0]))) return;
  return fields;
}

function parseItem(fields) {
  if (fields.length !== 4) return;
  const [section, countText, conditionText, ammoText] = fields;
  if (section === '-' || !sectionPattern.test(section) || !integer.test(countText) ||
      !decimal.test(conditionText) || !integer.test(ammoText)) return;
  const count = Number(countText), condition = Number(conditionText), ammo = Number(ammoText);
  if (count < 1 || count > 16 || condition < 0 || condition > 1 || ammo > 100) return;
  return { section, count, condition, ammo };
}

/** Parse one complete worker inspection reply. Malformed and partial replies return undefined. */
export function parseCorpseList(text) {
  const fields = readLine(text);
  if (!fields) return;
  return parseList(fields);
}

function parseList(fields) {
  const [seq, kind, ...encoded] = fields;
  if (kind === 'none' && !encoded.length) return { seq: Number(seq), kind, rows: [] };
  if (kind !== 'list' || !encoded.length || encoded.length > MAX_CORPSE_ROWS) return;
  const tokens = new Set();
  const rows = [];
  for (const entry of encoded) {
    const [token, ...itemFields] = entry.split(',');
    const item = parseItem(itemFields);
    if (!validToken(token) || tokens.has(token) || !item) return;
    rows.push({ token, ...item });
    tokens.add(token);
  }
  return { seq: Number(seq), kind, rows };
}

function parseClaim(fields) {
  const [seq, kind, ...itemFields] = fields;
  if (kind === 'none' && !itemFields.length) return { seq: Number(seq), kind };
  const item = kind === 'item' && parseItem(itemFields);
  if (item) return { seq: Number(seq), kind, item };
}

function claimBinding(fields, kind) {
  const [seq, type, epoch, target, token] = fields;
  if (fields.length === 5 && type === kind && /^[0-9]{29}$/.test(epoch) && validId(target) && validToken(token))
    return { seq: Number(seq), epoch, target, token };
}

function parseAttemptResult(text) {
  if (typeof text !== 'string' || text.length > 16384 || !text.endsWith('\n')) return;
  const boundary = text.indexOf('\n');
  const header = readLine(text.slice(0, boundary + 1));
  const result = readLine(text.slice(boundary + 1));
  if (!header || !result) return;
  const binding = claimBinding(header, 'attempt-v1');
  const claimed = parseClaim(result);
  if (binding && claimed?.kind === 'item' && claimed.seq === binding.seq) return { ...claimed, ...binding };
}

export function parseWorkerResult(verb, text) {
  const fields = readLine(text);
  if (!fields) return verb === 'claim' ? parseAttemptResult(text) : undefined;
  const [seq, kind] = fields;
  if (fields.length === 2 && kind === 'error')
    return { seq: Number(seq), kind: 'none', ...(verb === 'inspect' && { rows: [] }) };
  if (verb === 'inspect') return parseList(fields);
  if (verb === 'claim') {
    const rejected = claimBinding(fields, 'rejected-v1');
    return rejected ? { ...rejected, kind: 'rejected' } : parseClaim(fields);
  }
  if (verb === 'hit' && fields.length === 2 && (kind === 'hit' || kind === 'none'))
    return { seq: Number(seq), kind };
}

function sameItem(first, second) {
  return first.section === second.section && first.count === second.count &&
    first.condition === second.condition && first.ammo === second.ammo;
}

/**
 * One authority per worker lifetime. getSession(session, now) returns current
 * trusted { pose, down } and getBody(target, now) returns a fresh population row.
 */
export function createCorpseAuthority({
  level, getSession, getBody, geometry,
  maxSessions = 256, listMs = 15000, queueMs = 1500, resultMs = 5000,
}) {
  if (!validId(level) || typeof getSession !== 'function' || typeof getBody !== 'function' ||
      (geometry && typeof geometry.allows !== 'function') ||
      ![maxSessions, listMs, queueMs, resultMs].every(sequence)) {
    throw new TypeError('Invalid corpse authority options');
  }

  const sessions = new Map();
  const operations = new Map();
  const reservations = new Map();
  let lastSequence = 0;

  function actorAt(session, target, now) {
    const player = getSession(session, now);
    const pose = player?.pose;
    if (!validPoint(pose) || !validId(pose.id) || pose.level !== level || player.down) return;
    const body = getBody(target, now);
    if (!validPoint(body) || body.id !== target || body.hp !== 0 || (body.level != null && body.level !== level) ||
        (body.owner != null && body.owner !== pose.id) ||
        Math.hypot(pose.x - body.x, pose.y - body.y, pose.z - body.z) > 3 ||
        (geometry && !geometry.allows(pose, body))) return;
    return pose.id;
  }

  function invalidateToken(operation) {
    for (const session of sessions.values()) {
      if (session.target === operation.target) session.rows?.delete(operation.item.token);
    }
    for (const other of operations.values()) {
      if (other.verb === 'inspect' && other.target === operation.target && other.sentAt !== undefined)
        other.invalidated = true;
    }
  }

  function remove(operation) {
    operations.delete(operation.ticket);
    if (sessions.get(operation.session)?.operation === operation)
      sessions.get(operation.session).operation = undefined;
    if (operation.reservation) reservations.delete(operation.reservation);
  }

  function expire(now) {
    if (!validTime(now)) return;
    for (const operation of operations.values()) {
      const sent = operation.sentAt !== undefined;
      const deadline = sent ? operation.sentAt + resultMs : operation.at + queueMs;
      if (now < deadline) continue;
      if (sent && operation.item) invalidateToken(operation);
      remove(operation);
    }
    for (const [session, entry] of sessions) {
      if (!entry.operation && now >= entry.expires) sessions.delete(session);
    }
  }

  function newOperation(session, entry, verb, now, item, reservation) {
    const ticket = Object.freeze({});
    const operation = { ticket, session, owner: entry.owner, target: entry.target, verb, at: now, item, reservation };
    operations.set(ticket, operation);
    entry.operation = operation;
    if (reservation) reservations.set(reservation, operation);
    return ticket;
  }

  function requestList(session, target, now) {
    if (session == null || !validId(target) || !validTime(now)) return;
    expire(now);
    const old = sessions.get(session);
    if (old?.operation || operations.size >= maxSessions || (!old && sessions.size >= maxSessions)) return;
    const owner = actorAt(session, target, now);
    if (!owner) return;
    const entry = { owner, target, expires: now + queueMs };
    sessions.set(session, entry);
    return newOperation(session, entry, 'inspect', now);
  }

  function requestClaim(session, target, token, now) {
    if (session == null || !validId(target) || !validToken(token) || !validTime(now)) return;
    expire(now);
    const entry = sessions.get(session);
    if (!entry || entry.operation || entry.target !== target || now >= entry.expires ||
        operations.size >= maxSessions || actorAt(session, target, now) !== entry.owner) return;
    const item = entry.rows?.get(token);
    const reservation = `${target}\0${token}`;
    if (!item || reservations.has(reservation)) return;
    return newOperation(session, entry, 'claim', now, item, reservation);
  }

  function dispatch(ticket, seq, now, write) {
    if (!validTime(now) || !sequence(seq) || seq <= lastSequence || typeof write !== 'function') return 'rejected';
    expire(now);
    const operation = operations.get(ticket);
    if (!operation || operation.writing || operation.sentAt !== undefined || now < operation.at) return 'rejected';
    const { session, target, owner, item, verb, reservation } = operation;
    const entry = sessions.get(session);
    if (entry?.operation !== operation || actorAt(session, target, now) !== owner ||
        (item && (now >= entry.expires || entry.rows.get(item.token) !== item ||
          reservations.get(reservation) !== operation))) {
      remove(operation);
      return 'rejected';
    }
    const command = { seq, verb, target, ...(item && { token: item.token }) };
    operation.writing = true;
    try {
      if (write(command, item) !== true) return 'retry';
    } finally {
      operation.writing = false;
    }
    operation.seq = seq;
    operation.sentAt = now;
    lastSequence = seq;
    return 'sent';
  }

  function complete(ticket, text, now) {
    if (!validTime(now)) return;
    expire(now);
    const operation = operations.get(ticket);
    if (!operation || operation.sentAt === undefined || now < operation.sentAt) return;
    const { session, target, owner, item, verb } = operation;
    const result = parseWorkerResult(verb, text);
    if (!result || result.seq !== operation.seq ||
        (result.epoch && (result.target !== target || result.token !== item?.token))) return;
    const entry = sessions.get(session);
    remove(operation);

    if (verb === 'inspect') {
      if (operation.invalidated || !entry || actorAt(session, target, now) !== owner) {
        sessions.delete(session);
        return;
      }
      entry.rows = new Map(result.rows.map((row) => [row.token, Object.freeze(row)]));
      entry.revision = result.seq;
      entry.expires = now + listMs;
      return { kind: result.kind, target, owner, revision: entry.revision, rows: [...entry.rows.values()] };
    }

    // A sent claim can consume the body after disconnect. Settle it once
    // against the original durable owner, independently of any new session.
    invalidateToken(operation);
    const claimed = result.kind === 'item' && sameItem(item, result.item);
    return claimed
      ? { kind: 'item', target, token: item.token, owner, ...result.item }
      : { kind: 'none', target, token: item.token, owner };
  }

  function snapshot(session, now) {
    if (!validTime(now)) return;
    expire(now);
    const entry = sessions.get(session);
    if (!entry?.rows || now >= entry.expires || actorAt(session, entry.target, now) !== entry.owner) return;
    return { target: entry.target, owner: entry.owner, revision: entry.revision, rows: [...entry.rows.values()] };
  }

  function leave(session) {
    const operation = sessions.get(session)?.operation;
    if (operation && (!operation.item || operation.sentAt === undefined)) remove(operation);
    sessions.delete(session);
  }

  return { requestList, requestClaim, dispatch, complete, snapshot, expire, leave };
}
