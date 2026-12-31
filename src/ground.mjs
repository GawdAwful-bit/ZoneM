import { types } from 'node:util';
import { validPosition } from './world.mjs';

const validId = (value) => typeof value === 'string' && value.length === 32 && /^[0-9a-f]+$/.test(value);
const identifier = (value, max) => typeof value === 'string' &&
  value.length >= 1 && value.length <= max && !/[^A-Za-z0-9_-]/.test(value);

// The scene validates access, range and the native item before using this ledger.
export function openGround(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ground_drops (
      ordinal INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
      owner TEXT NOT NULL,
      level TEXT NOT NULL,
      source TEXT NOT NULL,
      x REAL NOT NULL CHECK (x BETWEEN -100000 AND 100000),
      y REAL NOT NULL CHECK (y BETWEEN -100000 AND 100000),
      z REAL NOT NULL CHECK (z BETWEEN -100000 AND 100000),
      count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 16)
    ) STRICT;
  `);
  const fields = 'id, owner, level, source, x, y, z, count';
  const insert = db.prepare(`INSERT INTO ground_drops (${fields}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const all = db.prepare(`SELECT ${fields} FROM ground_drops ORDER BY ordinal`);
  const claim = db.prepare(`DELETE FROM ground_drops WHERE id = ? RETURNING ${fields}`);

  return {
    place(row) {
      const { id, owner, level, source, x, y, z, count } = row ?? {};
      if (!validId(id) || !identifier(owner, 40) || !identifier(level, 64) || !identifier(source, 64) ||
        !validPosition({ x, y, z }) || !Number.isInteger(count) || count < 1 || count > 16)
        throw new RangeError('Invalid ground drop');
      insert.run(id, owner, level, source, x, y, z, count);
    },
    list() {
      return all.all().map((row) => ({ ...row }));
    },
    // Credit must make its durable writes synchronously on this same connection.
    take(id, creditCallback) {
      if (!validId(id)) throw new RangeError('Invalid ground drop ID');
      if (typeof creditCallback !== 'function' || types.isAsyncFunction(creditCallback) ||
        types.isGeneratorFunction(creditCallback))
        throw new TypeError('Ground drop credit must be a synchronous callback');

      db.exec('SAVEPOINT ground_take');
      try {
        // Claim in one write so a second connection cannot claim the same drop.
        const row = claim.get(id);
        if (row) {
          const result = creditCallback({ ...row });
          if (typeof result?.then === 'function') {
            if (types.isPromise(result)) result.catch(() => {});
            throw new TypeError('Ground drop credit must be synchronous');
          }
        }
        db.exec('RELEASE ground_take');
        return row && { ...row };
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK TO ground_take; RELEASE ground_take');
        throw error;
      }
    },
  };
}
