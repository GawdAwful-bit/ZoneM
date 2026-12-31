import { closeSync, lstatSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validPosition } from '../src/world.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldId = /^[a-f0-9]{32}$/;
const level = /^[a-z0-9_]{1,64}$/;
const requestId = /^[A-Za-z0-9_-]{1,64}$/;
const nativeName = /^[A-Za-z0-9_.-]{1,96}$/;
const retryMs = 1500;
const codes = new Set([
  'INVALID_STASH_REQUEST', 'STASH_BACKPACK_UNAVAILABLE', 'STASH_OUT_OF_REACH',
  'STASH_REQUEST_CONFLICT', 'STASH_INVALID_ANCHOR', 'STASH_WORKER_UNAVAILABLE',
  'STASH_WORKER_CHANGED', 'STASH_WORKER_TIMEOUT', 'STASH_CHECKPOINT_REQUIRED',
  'STASH_BUSY', 'STASH_UNAVAILABLE',
]);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const revision = (value) => Number.isSafeInteger(value) && value >= 0;
const nativeId = (text) => /^\d{1,5}$/.test(text) && Number(text) <= 65534;
const scopeValid = (scope) => matches(worldId, scope?.worldId) && matches(uuid, scope?.characterId) &&
  matches(level, scope?.level);
const payloadValid = (payload) => matches(requestId, payload?.request) && matches(uuid, payload?.backpackId) &&
  revision(payload?.revision);
const payloadEquals = (one, two) => one && two && one.request === two.request &&
  one.backpackId === two.backpackId && one.revision === two.revision;

function success(frame, scope, request) {
  const { container, position } = frame ?? {};
  if (frame?.type !== 'stash-result' || frame.request !== request || frame.ok !== true ||
      container?.worldId !== scope.worldId || container.level !== scope.level ||
      !matches(uuid, container.containerId) || !revision(container.revision) ||
      position?.level !== scope.level || !validPosition(position)) return;
  return {
    type: 'stash-result', request, ok: true,
    container: {
      worldId: scope.worldId, level: scope.level, containerId: container.containerId,
      revision: container.revision,
    },
    position: { level: scope.level, x: position.x, y: position.y, z: position.z },
  };
}

function journalFile(filename) {
  if (typeof filename !== 'string' || !filename || filename === ':memory:') throw Error('Use a private stash journal file');
  const path = resolve(filename);
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1) throw Error('The stash journal must be its own regular file');
  }
  return path;
}

// Kept outside the native mailbox. Only the trusted bridge writes approvals
// and only an authenticated, validated result can advance a pending operation.
export function openStashBridgeJournal(filename) {
  const db = new DatabaseSync(journalFile(filename), { timeout: 250 });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'").all();
    if (tables.some(({ name }) => name !== 'client_stash_operations'))
      throw Error('Use a separate client stash journal database');
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal')
      throw Error('The stash journal requires SQLite WAL support');
    db.exec(`
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS client_stash_operations (
        world TEXT NOT NULL, character TEXT NOT NULL, level TEXT NOT NULL, request TEXT NOT NULL,
        lot TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision >= 0),
        result TEXT, delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1)),
        CHECK(delivered = 0 OR result IS NOT NULL),
        PRIMARY KEY (world, character, request), UNIQUE(world, lot)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS client_stash_one_outstanding
        ON client_stash_operations (world, character) WHERE delivered = 0;
    `);
    const pending = db.prepare(`SELECT level, request, lot AS backpackId, revision, result
      FROM client_stash_operations WHERE world = ? AND character = ? AND delivered = 0`);
    const knownRequest = db.prepare(`SELECT 1 FROM client_stash_operations
      WHERE world = ? AND character = ? AND request = ?`);
    const knownLot = db.prepare('SELECT 1 FROM client_stash_operations WHERE world = ? AND lot = ?');
    const add = db.prepare(`INSERT INTO client_stash_operations (world, character, level, request, lot, revision)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
    const complete = db.prepare(`UPDATE client_stash_operations SET result = ?
      WHERE world = ? AND character = ? AND level = ? AND request = ? AND result IS NULL AND delivered = 0`);
    const acknowledge = db.prepare(`UPDATE client_stash_operations SET delivered = 1
      WHERE world = ? AND character = ? AND level = ? AND request = ? AND result IS NOT NULL AND delivered = 0`);
    return {
      close: () => db.close(),
      seenRequest: (scope, request) => Boolean(knownRequest.get(scope.worldId, scope.characterId, request)),
      seenLot: (scope, lot) => Boolean(knownLot.get(scope.worldId, lot)),
      pending(scope) {
        const row = pending.get(scope.worldId, scope.characterId);
        if (!row) return;
        const { result: text, level: savedLevel, ...payload } = row;
        const saved = { ...scope, level: savedLevel };
        if (!scopeValid(saved) || !payloadValid(payload)) throw Error('Invalid pending stash journal row');
        const result = text === null ? undefined : success(JSON.parse(text), saved, payload.request);
        if (text !== null && !result) throw Error('Invalid stash result in journal');
        return { level: savedLevel, payload, result };
      },
      arm(scope, payload) {
        if (!scopeValid(scope) || !payloadValid(payload)) throw Error('Invalid stash journal operation');
        return add.run(scope.worldId, scope.characterId, scope.level, payload.request,
          payload.backpackId, payload.revision).changes === 1;
      },
      complete(scope, result) {
        const clean = scopeValid(scope) && success(result, scope, result?.request);
        if (!clean || !matches(requestId, clean.request)) throw Error('Invalid stash journal result');
        return complete.run(JSON.stringify(clean), scope.worldId, scope.characterId, scope.level, clean.request).changes === 1;
      },
      acknowledge(scope, request) {
        return acknowledge.run(scope.worldId, scope.characterId, scope.level, request).changes === 1;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function evidenceFor(scope, fields) {
  const [request, actor, bag, name] = fields;
  if (fields.length !== 4 || !matches(requestId, request) || !nativeId(actor) || !nativeId(bag) ||
      Number(actor) === Number(bag) || !matches(nativeName, name)) return;
  return { ...scope, request, actorNativeId: +actor, bagNativeId: +bag, nativeName: name };
}

function payloadFor(fields) {
  const [request, backpackId, value] = fields;
  if (fields.length !== 3 || !/^\d{1,16}$/.test(value)) return;
  const payload = { request, backpackId, revision: Number(value) };
  if (payloadValid(payload)) return payload;
}

function custodyPayload(evidence, binding) {
  if (binding?.exclusive !== true || binding.section !== 'itm_backpack' || binding.count !== 1 ||
      !Object.entries(evidence).every(([key, value]) => binding[key] === value) || !payloadValid(binding)) return;
  const { request, backpackId, revision } = binding;
  return { request, backpackId, revision };
}

export function createStashBridge({ journal, resolveCustody, onError = () => {} } = {}) {
  if (!['pending', 'seenRequest', 'seenLot', 'arm', 'complete', 'acknowledge']
    .every((key) => typeof journal?.[key] === 'function') ||
      typeof resolveCustody !== 'function' || typeof onError !== 'function')
    throw Error('Stash transport requires a trusted custody resolver and durable journal');
  let active;
  return {
    reset() {
      active?.control.abort();
      active = undefined;
    },
    session(scope) {
      if (!scopeValid(scope) || !matches(uuid, scope.generation)) throw Error('Invalid authenticated stash scope');
      if (active?.scope.generation === scope.generation) return;
      active?.control.abort();
      active = { scope, pending: journal.pending(scope), sequence: -1, nextSend: 0, control: new AbortController() };
    },
    rows() {
      if (!active) return [];
      const { scope, pending, intent, offer, armed, failure } = active;
      const rows = [['stash-session', scope.generation, scope.worldId, scope.characterId, scope.level].join(' ')];
      if (pending && pending.level === scope.level) {
        const { request, backpackId, revision } = pending.payload;
        if (!armed) rows.push(['stash-resume', request, backpackId, revision].join(' '));
        else if (pending.result) {
          const { container, position: { x, y, z } } = pending.result;
          rows.push(['stash-result', request, 'placed', container.worldId, container.level,
            container.containerId, container.revision, x, y, z].join(' '));
          active.shown = true;
        } else if (failure) rows.push(['stash-result', request, 'unconfirmed', failure].join(' '));
      } else if (!pending && offer) {
        rows.push(['stash-arm', offer.request, intent.actorNativeId, intent.bagNativeId, intent.nativeName,
          offer.backpackId, offer.revision].join(' '));
      }
      return rows;
    },
    attach(native, message, now, canSend) {
      const state = active;
      if (!state || message.seq <= state.sequence) return;
      state.sequence = message.seq;
      const rows = native.split('\n').slice(1, -2).filter((line) => line.startsWith('stash-'));
      if (rows.length !== 1) return;
      const [kind, ...fields] = rows[0].split(' ');
      const { scope } = state;
      if (kind === 'stash-intent' && !state.pending && !state.intent && canSend) {
        const intent = evidenceFor(scope, fields);
        if (!intent || journal.seenRequest(scope, intent.request)) return;
        state.intent = intent;
        Promise.resolve().then(() => {
          if (active === state) return resolveCustody(Object.freeze({ ...intent }), { signal: state.control.signal });
        }).then((binding) => {
          if (active !== state) return;
          const payload = custodyPayload(intent, binding);
          if (payload && !journal.seenLot(scope, payload.backpackId)) state.offer = payload;
        }).catch((error) => {
          if (active === state) {
            try { onError(error); } catch { /* Custody remains blocked. */ }
          }
        });
        return;
      }
      if (kind === 'stash-ack' && fields.length === 1 && state.shown && state.pending?.result &&
          fields[0] === state.pending.payload.request && journal.acknowledge(scope, fields[0])) {
        state.pending = state.intent = state.offer = state.failure = undefined;
        state.armed = state.sent = state.shown = false;
        return;
      }
      if (kind !== 'stash-payload') return;
      const payload = payloadFor(fields);
      if (!payload) return;
      if (!state.pending) {
        if (!canSend || !payloadEquals(state.offer, payload) || !journal.arm(scope, payload)) return;
        state.pending = { level: scope.level, payload };
        state.intent = state.offer = undefined;
      }
      if (state.pending.level !== scope.level || !payloadEquals(state.pending.payload, payload)) return;
      state.armed = true;
      if (!canSend || state.pending.result || now < state.nextSend) return;
      if (JSON.stringify({ ...message, stash: payload }).length > 3900) return;
      message.stash = payload;
      state.sent = true;
      state.nextSend = now + retryMs;
    },
    receive(frame) {
      const state = active;
      if (!state?.sent || !state.pending || state.pending.result ||
          frame?.request !== state.pending.payload.request) return;
      const result = success(frame, state.scope, state.pending.payload.request);
      if (result && journal.complete(state.scope, result)) {
        state.pending.result = result;
        return structuredClone({ ...result, generation: state.scope.generation });
      }
      if (frame?.ok === false && codes.has(frame.code) && state.failure !== frame.code) {
        state.failure = frame.code;
        return { type: 'stash-result', request: frame.request, ok: false, code: frame.code,
          generation: state.scope.generation };
      }
    },
  };
}
