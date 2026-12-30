import { createModule as createHousing } from './housing.mjs';
import { createModule as createBusinesses } from './businesses.mjs';
import { createModule as createMissions } from './missions.mjs';

// Trusted server-side factories only. Register custom factories here.
const registry = { housing: createHousing, businesses: createBusinesses, missions: createMissions };
const INITIAL_BALANCE = 1000;
const MAX_BALANCE = 1_000_000_000;
const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  throw error;
};
const identifier = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(value)) fail('INVALID_ARGUMENT');
  return value;
};
const integer = (value, min, max) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('INVALID_ARGUMENT');
  return value;
};

/** The caller owns the transaction surrounding execute(). */
export function createModules(db, enabled = []) {
  if (!Array.isArray(enabled) || enabled.some((x) => typeof x !== 'string' || !Object.hasOwn(registry, x)))
    throw new Error('Invalid enabled modules');
  const active = new Set(enabled);
  db.exec(`
    CREATE TABLE IF NOT EXISTS balances (player_id TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance >= 0));
  `);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) =>
    db
      .prepare(sql)
      .all(...params)
      .map((row) => ({ ...row }));
  const ensure = (id) =>
    run('INSERT OR IGNORE INTO balances (player_id, balance) VALUES (?, ?)', id, INITIAL_BALANCE);
  const debit = (id, amount) => {
    if (
      !run(
        'UPDATE balances SET balance = balance - ? WHERE player_id = ? AND balance >= ?',
        amount,
        id,
        amount,
      ).changes
    )
      fail('INSUFFICIENT_FUNDS');
  };
  const credit = (id, amount) => {
    if (
      !run(
        'UPDATE balances SET balance = balance + ? WHERE player_id = ? AND balance <= ?',
        amount,
        id,
        MAX_BALANCE - amount,
      ).changes
    )
      fail('BALANCE_LIMIT');
  };
  const context = { db, run, get, all, fail, identifier, integer, debit, credit };
  const handlers = new Map([...active].map((name) => [name, registry[name](context)]));
  function execute(playerId, action, args = {}) {
    if (
      typeof playerId !== 'string' ||
      !/^[\x21-\x7e]{1,128}$/.test(playerId) ||
      typeof action !== 'string' ||
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args)
    )
      fail('INVALID_ARGUMENT');
    if (action !== 'balance' && !active.has(action.split('.')[0])) fail('MODULE_DISABLED');
    if (action === 'balance' && active.size === 0) fail('MODULE_DISABLED');
    ensure(playerId);
    if (action === 'balance')
      return { balance: get('SELECT balance FROM balances WHERE player_id = ?', playerId).balance };
    return handlers.get(action.split('.')[0])(playerId, action, args);
  }

  return { execute };
}
