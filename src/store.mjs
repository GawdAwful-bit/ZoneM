import { openWorld } from './persistence.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createModules } from '../modules/index.mjs';

export function openStore(path, enabled, playtest = false, registry, settings) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS receipts (
        player TEXT, request TEXT, payload TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(player, request)
      )`);
    const modules = (registry ? registry.createModules : createModules)(db, enabled, settings);
    const lookup = db.prepare('SELECT payload, result FROM receipts WHERE player=? AND request=?');
    const save = db.prepare('INSERT INTO receipts VALUES (?,?,?,?)');
    return {
      world: playtest ? openWorld(db) : undefined,
      manifest: modules.manifest,
      notify: modules.notify,
      close: () => db.close(),
      execute(player, { request, action, args = {} }) {
        if (
          typeof request !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,64}$/.test(request) ||
          typeof action !== 'string' ||
          !/^[a-z][a-z.]{0,47}$/.test(action) ||
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args)
        )
          return { code: 'INVALID_COMMAND' };
        if (action !== 'balance' && !enabled.includes(action.split('.')[0])) {
          return { code: 'MODULE_DISABLED' };
        }
        const payload = JSON.stringify([action, args]);
        db.exec('BEGIN IMMEDIATE');
        try {
          const old = lookup.get(player, request);
          if (old) {
            db.exec('COMMIT');
            return old.payload === payload ? { data: JSON.parse(old.result) } : { code: 'REQUEST_CONFLICT' };
          }
          const data = modules.execute(player, action, args);
          // Queries are live and don't accumulate receipts.
          if (!modules.isQuery(action)) {
            save.run(player, request, payload, JSON.stringify(data));
          }
          db.exec('COMMIT');
          return { data };
        } catch (error) {
          db.exec('ROLLBACK');
          if (/^[A-Z_]+$/.test(error.code) && !error.code.startsWith('ERR_')) return { code: error.code };
          throw error;
        }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
