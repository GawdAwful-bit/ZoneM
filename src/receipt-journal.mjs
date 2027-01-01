import { closeSync, lstatSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { parseWorkerResult } from './corpses.mjs';
import { surfaceLevels } from './maps.mjs';

const tables = ['receipt_journal', 'receipt_worker_cursors', 'receipt_intents', 'receipt_worker_rejections'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validUUID = (value) => typeof value === 'string' && value.length === 36 && uuid.test(value);
export const isReceiptCharacterId = validUUID;
export const receiptClaimLine = (worker, seq, target, token) =>
  `${seq} claim ${target} ${token} receipt-v1 ${worker.epoch}\n`;
const sequence = (value) => Number.isSafeInteger(value) && value > 0;
const identifier = (value, limit) => typeof value === 'string' && value.length > 0 &&
  value.length <= limit && value !== '-' && !/[^A-Za-z0-9_-]/.test(value);

function workerKey(worker) {
  const { level, epoch } = worker ?? {};
  if (!surfaceLevels.includes(level) || typeof epoch !== 'string' || epoch.length !== 29 || /[^0-9]/.test(epoch))
    throw new RangeError('Invalid receipt worker identity');
  return [level, epoch];
}

function checkedGrant(grant) {
  const { id, section, count, condition, ammo } = grant ?? {};
  if (!validUUID(id) || typeof section !== 'string' || section.length < 1 || section.length > 96 ||
    section === '-' || /[^A-Za-z0-9_.-]/.test(section) ||
    !Number.isInteger(count) || count < 1 || count > 16 ||
    !Number.isFinite(condition) || condition < 0 || condition > 1 ||
    !Number.isInteger(ammo) || ammo < 0 || ammo > 100)
    throw new RangeError('Invalid native receipt grant');
  return { id, section, count, condition, ammo };
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try { db.exec('ROLLBACK'); } catch (rollback) {
        throw new AggregateError([error, rollback], error.message);
      }
    }
    throw error;
  }
}

function intent(row) {
  if (!row) return;
  return {
    worker: { level: row.level, epoch: row.epoch }, sequence: row.command_seq,
    characterId: row.character_id, target: row.target, token: row.token,
    grant: checkedGrant(JSON.parse(row.grant)), confirmed: row.confirmed === 1,
  };
}

function journalFile(filename) {
  if (typeof filename !== 'string' || !filename || filename === ':memory:')
    throw Error('Use a persistent file for the receipt journal.');
  const path = resolve(filename);
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1) throw Error('The receipt journal must be its own regular file.');
  }
  return path;
}

/** Open a separate, server-private SQLite journal bound to one world. */
export function openReceiptJournal(filename, { worldId, maxPending = 64 } = {}) {
  if (typeof worldId !== 'string' || worldId.length !== 32 || /[^a-f0-9]/.test(worldId) ||
    !Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 1024)
    throw new RangeError('Invalid receipt journal world or capacity');
  const db = new DatabaseSync(journalFile(filename), { timeout: 250 });
  try {
    const existing = db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*'").all();
    if (existing.some(({ name }) => !tables.includes(name)))
      throw Error('Use a separate SQLite file for the native receipt journal.');
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal')
      throw Error('The receipt journal requires SQLite WAL support.');
    db.exec('PRAGMA synchronous = FULL');
    transaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS receipt_journal (
          slot INTEGER PRIMARY KEY CHECK (slot = 1), version INTEGER NOT NULL, world_id TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS receipt_worker_cursors (
          level TEXT NOT NULL, epoch TEXT NOT NULL, last_seq INTEGER NOT NULL,
          PRIMARY KEY (level, epoch)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS receipt_intents (
          ordinal INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
          level TEXT NOT NULL, epoch TEXT NOT NULL, command_seq INTEGER NOT NULL,
          character_id TEXT NOT NULL, target TEXT NOT NULL, token TEXT NOT NULL, grant TEXT NOT NULL,
          confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
          UNIQUE (level, epoch, command_seq)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS receipt_one_unresolved_per_worker
          ON receipt_intents (level, epoch) WHERE confirmed = 0;
        CREATE TABLE IF NOT EXISTS receipt_worker_rejections (
          level TEXT NOT NULL, epoch TEXT NOT NULL, command_seq INTEGER NOT NULL,
          id TEXT NOT NULL, target TEXT NOT NULL, token TEXT NOT NULL,
          PRIMARY KEY (level, epoch)
        ) STRICT;
      `);
      const metadata = db.prepare('SELECT version, world_id FROM receipt_journal WHERE slot = 1').get();
      if (metadata && (![1, 2].includes(metadata.version) || metadata.world_id !== worldId))
        throw Error('The receipt journal belongs to a different world or version.');
      // Version 1 could mark a positive reply confirmed without a worker binding.
      // Never promote those confirmations to proof of native removal.
      if (metadata?.version !== 2 && db.prepare('SELECT 1 FROM receipt_intents WHERE confirmed=1 LIMIT 1').get())
        throw Error('Legacy native receipt confirmations require reconciliation before migration.');
      if (!metadata) db.prepare('INSERT INTO receipt_journal VALUES (1, 2, ?)').run(worldId);
      else if (metadata.version === 1) db.exec('UPDATE receipt_journal SET version=2 WHERE slot=1');
    });
    const byCommand = db.prepare('SELECT * FROM receipt_intents WHERE level = ? AND epoch = ? AND command_seq = ?');
    const byId = db.prepare('SELECT * FROM receipt_intents WHERE id = ?');
    const cursor = db.prepare('SELECT last_seq FROM receipt_worker_cursors WHERE level = ? AND epoch = ?');
    const advance = db.prepare(`
      INSERT INTO receipt_worker_cursors VALUES (?, ?, ?)
      ON CONFLICT(level, epoch) DO UPDATE SET last_seq = excluded.last_seq
    `);
    const count = db.prepare('SELECT count(*) AS total FROM receipt_intents');
    const add = db.prepare(`
      INSERT INTO receipt_intents (id, level, epoch, command_seq, character_id, target, token, grant)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
    `);
    const confirm = db.prepare('UPDATE receipt_intents SET confirmed = 1 WHERE id = ? RETURNING *');
    const abandon = db.prepare(`
      DELETE FROM receipt_intents WHERE id = ? AND level = ? AND epoch = ? AND command_seq = ? AND confirmed = 0
    `);
    const remove = db.prepare('DELETE FROM receipt_intents WHERE id = ? AND confirmed = 1');
    const rejected = db.prepare(`SELECT 1 FROM receipt_worker_rejections
      WHERE level = ? AND epoch = ? AND command_seq = ? AND id = ? AND target = ? AND token = ?`);
    const saveRejection = db.prepare(`INSERT INTO receipt_worker_rejections VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(level, epoch) DO UPDATE SET command_seq = excluded.command_seq,
        id = excluded.id, target = excluded.target, token = excluded.token`);
    const all = db.prepare('SELECT * FROM receipt_intents ORDER BY ordinal');
    const byWorker = db.prepare('SELECT * FROM receipt_intents WHERE level = ? AND epoch = ? ORDER BY ordinal');

    return {
      close: () => db.close(),
      lastSequence(worker) {
        return cursor.get(...workerKey(worker))?.last_seq ?? 0;
      },
      list(worker) {
        return (worker === undefined ? all.all() : byWorker.all(...workerKey(worker))).map(intent);
      },
      reserve({ worker, sequence: seq, characterId, target, token, grant }) {
        const key = workerKey(worker);
        if (!sequence(seq) || !validUUID(characterId) || !identifier(target, 64) || !identifier(token, 96))
          throw new RangeError('Invalid native receipt intent');
        const expected = checkedGrant(grant);
        const encoded = JSON.stringify(expected);
        return transaction(db, () => {
          const old = byCommand.get(...key, seq);
          if (old) {
            if (old.character_id !== characterId || old.target !== target || old.token !== token || old.grant !== encoded)
              throw Error('Native receipt intent conflicts with the reserved command.');
            return intent(old);
          }
          if ((cursor.get(...key)?.last_seq ?? 0) >= seq)
            throw Error('Native receipt command sequence was already used.');
          if (count.get().total >= maxPending) throw Error('The native receipt journal is full.');
          const saved = add.get(expected.id, ...key, seq, characterId, target, token, encoded);
          advance.run(...key, seq);
          return intent(saved);
        });
      },
      recordReply(worker, text) {
        const key = workerKey(worker);
        const reply = parseWorkerResult('claim', text);
        if (reply?.kind !== 'item' || reply.epoch !== worker.epoch) return;
        return transaction(db, () => {
          const reserved = byCommand.get(...key, reply.seq);
          if (!reserved) return;
          if (reply.target !== reserved.target || reply.token !== reserved.token)
            throw Error('Native receipt reply does not match the reserved command.');
          const saved = intent(reserved);
          if (JSON.stringify(checkedGrant({ id: saved.grant.id, ...reply.item })) !== reserved.grant)
            throw Error('Native receipt reply does not match the reserved item.');
          return saved.confirmed ? saved : intent(confirm.get(saved.grant.id));
        });
      },
      recordRejection(worker, receiptId, text) {
        const key = workerKey(worker);
        if (!validUUID(receiptId)) throw new RangeError('Invalid native receipt ID');
        const reply = parseWorkerResult('claim', text);
        if (reply?.kind !== 'rejected' || reply.epoch !== worker.epoch) return false;
        const args = [...key, reply.seq, receiptId, reply.target, reply.token];
        return transaction(db, () => {
          const reserved = byCommand.get(...key, reply.seq);
          if (!reserved) return Boolean(rejected.get(...args));
          if (reserved.confirmed || reserved.id !== receiptId || reserved.target !== reply.target || reserved.token !== reply.token)
            return false;
          if (abandon.run(receiptId, ...key, reply.seq).changes !== 1)
            throw Error('Could not settle the rejected native receipt.');
          saveRejection.run(...args);
          return true;
        });
      },
      // Only the caller can prove that a native command was never published.
      discardUnpublished(worker, seq, receiptId) {
        if (!sequence(seq) || !validUUID(receiptId)) throw new RangeError('Invalid native receipt command');
        return abandon.run(receiptId, ...workerKey(worker), seq).changes === 1;
      },
      apply(receiptId, confirmLoot) {
        if (!validUUID(receiptId) || typeof confirmLoot !== 'function' || types.isAsyncFunction(confirmLoot) ||
          types.isGeneratorFunction(confirmLoot)) throw new TypeError('Provide a receipt ID and synchronous confirmLoot');
        return transaction(db, () => {
          const saved = intent(byId.get(receiptId));
          if (!saved?.confirmed) return;
          const status = confirmLoot(saved.characterId, Object.freeze(saved.grant));
          if (types.isPromise(status)) status.catch(() => {});
          if (!['queued', 'pending', 'acknowledged'].includes(status))
            throw Error('The world did not confirm the native receipt.');
          remove.run(receiptId);
          return status;
        });
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
