import { openSquadSeedFence } from './squad-seed-store.mjs';
import { openSquadAuthority } from './squad-authority.mjs';
import { createSquadPublication } from './squad-publication.mjs';
import {stockCatalogue} from './story-catalogue.mjs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { surfaceLevels } from './maps.mjs';

const levels = new Set(surfaceLevels);
const storyToken = /^[a-zA-Z0-9_.-]{1,80}$/;
const sectionToken = /^[a-zA-Z0-9_.-]{1,96}$/;
const validToken = (value, pattern) => typeof value === 'string' && value !== '-' && pattern.test(value);
const validNative = (value) => Number.isInteger(value) && value >= 0 && value < 0xffffffff && value !== 65535;

export function openStoryWorld(databasePath,{squadTracking=false,squadSeed}={}) {
  if(squadSeed!==undefined && !squadTracking) throw Error('Squad seeds require squadTracking');
  let authority;
  const db = new DatabaseSync(databasePath, { timeout: 5000 });
  try {
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal')
      throw Error('Story ownership requires a durable SQLite database in WAL mode');
    db.exec('PRAGMA synchronous = FULL');
    const registry = openMigration(db, stockCatalogue);
    if(!squadTracking && (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='squad_seed_fence'").get() ||
        (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='squad_authority'").get()
        && db.prepare('SELECT 1 FROM squad_authority LIMIT 1').get())))
      throw Error('This world has managed squads. Enable squadTracking before starting.');
    authority=squadTracking ? openSquadAuthority(databasePath) : undefined;
    const copyFence=authority && openSquadSeedFence(db,authority,squadSeed);
    const publication=authority && createSquadPublication({authority,storyRegistry:registry,copyFence});
    let closed = false;
    return {
      registry,
      forWorker(level,root,epoch,enrollment) {
        if(closed) throw Error('Worker world is closed');
        if(!publication) {
          if(epoch!==undefined)throw Error('Unexpected squad writer');
          return {registry};
        }
        return {squadBinding:publication.forWorker({...authority.worker(level,root),epoch,enrollment})};
      },
      close() {
        if (closed) return;
        closed = true;
        try { authority?.close() } finally { db.close() }
      },
    };
  } catch (error) {
    try { authority?.close() } finally { db.close() }
    throw error;
  }
}

// One registry per server, shared by all of its per-level worker adapters.
// Catalogue entries must come from audited stock data for this world.
export function openMigration(db, catalogue) {
  if (!Array.isArray(catalogue) || !catalogue.length) throw Error('Expected a stock story catalogue');
  const entries = new Map(), byNative = new Map(), byScript = new Map(), storySections = new Set();
  for (const { home, section, nativeStoryId = null, scriptStoryId = null } of catalogue) {
    if (!levels.has(home) || !validToken(section, sectionToken) ||
        (nativeStoryId === null && scriptStoryId === null) ||
        (nativeStoryId !== null && (!validNative(nativeStoryId) || byNative.has(nativeStoryId))) ||
        (scriptStoryId !== null && (!validToken(scriptStoryId, storyToken) || byScript.has(scriptStoryId))))
      throw Error('Invalid or repeated stock story identity');
    const key = nativeStoryId === null ? `story:s:${scriptStoryId}` : `story:n:${nativeStoryId}`;
    entries.set(key, { home, section, nativeStoryId, scriptStoryId });
    if (nativeStoryId !== null) byNative.set(nativeStoryId, key);
    if (scriptStoryId !== null) byScript.set(scriptStoryId, key);
    storySections.add(section);
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS story_ownership (
      story_key TEXT PRIMARY KEY, home TEXT NOT NULL, section TEXT NOT NULL,
      native_story_id INTEGER UNIQUE, script_story_id TEXT UNIQUE,
      owner TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
      lease_id TEXT UNIQUE, destination TEXT,
      CHECK ((lease_id IS NULL AND destination IS NULL) OR
        (lease_id IS NOT NULL AND destination IS NOT NULL AND destination <> owner))
    ) STRICT`);
    const saved = db.prepare('SELECT * FROM story_ownership').all();
    if (saved.length) {
      if (saved.some((row) => {
        const entry = entries.get(row.story_key);
        return !entry || entry.home !== row.home || entry.section !== row.section ||
          entry.nativeStoryId !== row.native_story_id || entry.scriptStoryId !== row.script_story_id ||
          !levels.has(row.owner) || (row.destination !== null && !levels.has(row.destination));
      })) throw Error('Stock story catalogue differs from saved world');
    }
    if(saved.length < entries.size) {
      const present=new Set(saved.map(row=>row.story_key));
      const seed = db.prepare(`INSERT INTO story_ownership
        (story_key, home, section, native_story_id, script_story_id, owner, revision) VALUES (?,?,?,?,?,?,1)`);
      for (const [key, { home, section, nativeStoryId, scriptStoryId }] of entries)
        if(!present.has(key))seed.run(key, home, section, nativeStoryId, scriptStoryId, home);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const workers = new Map();
  const projectedBy = new WeakMap();
  const publications = new WeakMap();
  const active = (worker) => db.isOpen && !!worker && workers.get(worker.level) === worker;
  const find = db.prepare('SELECT story_key, owner, revision, lease_id, destination FROM story_ownership WHERE story_key=?');
  const pending = db.prepare('SELECT story_key, owner, revision, lease_id, destination FROM story_ownership WHERE lease_id IS NOT NULL ORDER BY story_key');
  const begin = db.prepare(`UPDATE story_ownership SET lease_id=?, destination=?, revision=revision+1
    WHERE story_key=? AND owner=? AND revision=? AND lease_id IS NULL AND revision<9007199254740991`);
  const reissue = db.prepare(`UPDATE story_ownership SET revision=revision+1
    WHERE story_key=? AND owner=? AND revision=? AND lease_id IS NULL AND revision<9007199254740991`);
  const commit = db.prepare(`UPDATE story_ownership SET owner=destination, lease_id=NULL, destination=NULL
    WHERE lease_id=? AND destination=?`);
  const cancel = db.prepare('UPDATE story_ownership SET lease_id=NULL, destination=NULL WHERE lease_id=? AND owner=?');

  function attach(level) {
    if (!db.isOpen) throw Error('Story ownership database is closed');
    if (!levels.has(level)) throw Error('Unsupported worker level');
    const worker = Object.freeze({ level });
    workers.set(level, worker);
    publications.set(worker, new Map());
    return worker;
  }

  function detach(worker) {
    return active(worker) && workers.delete(worker.level);
  }

  function keyFor({ section, nativeStoryId = null, scriptStoryId = null }) {
    const native = byNative.get(nativeStoryId), script = byScript.get(scriptStoryId);
    if ((nativeStoryId !== null && !native) || (scriptStoryId !== null && !script) ||
        (native && script && native !== script)) return;
    const key = native ?? script;
    if (entries.get(key)?.section === section) return key;
  }

  function revision(worker, key) {
    if (!active(worker) || !entries.has(key)) return;
    const row = find.get(key);
    if (row?.owner === worker.level && row.lease_id === null) return row.revision;
  }

  function publicState(row) {
    return { key: row.story_key, owner: row.owner, revision: row.revision,
      lease: row.lease_id === null ? null : { id: row.lease_id, destination: row.destination } };
  }

  function inspect(key) {
    if (!entries.has(key)) return;
    const row = find.get(key);
    if (row) return publicState(row);
  }

  function beginTransfer(worker, key, expectedRevision, destination) {
    if (!active(worker) || !entries.has(key) || !levels.has(destination) || destination === worker.level ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return;
    const id = randomUUID();
    if (begin.run(id, destination, key, worker.level, expectedRevision).changes === 1)
      return { id, destination };
  }

  function commitTransfer(worker, leaseId) {
    return active(worker) && typeof leaseId === 'string' && commit.run(leaseId, worker.level).changes === 1;
  }

  function cancelTransfer(worker, leaseId) {
    return active(worker) && typeof leaseId === 'string' && cancel.run(leaseId, worker.level).changes === 1;
  }

  // Input rows have passed the worker frame parser and carry separately
  // verified native evidence. Keep worker-local IDs for combat and loot.
  function project(worker, rows) {
    if (!active(worker)) return [];
    const previous = publications.get(worker);
    const visible = new Set();
    const keys = rows.map(keyFor), counts = new Map();
    // An inconsistent row still contests any audited aliases it names.
    // Count each alias key once per row, even when both aliases agree.
    for (const { nativeStoryId, scriptStoryId } of rows) {
      const native = byNative.get(nativeStoryId), script = byScript.get(scriptStoryId);
      if (native) counts.set(native, (counts.get(native) ?? 0) + 1);
      if (script && script !== native) counts.set(script, (counts.get(script) ?? 0) + 1);
    }
    const accepted = [];
    for (const [index, row] of rows.entries()) {
      const { nativeStoryId, scriptStoryId, storyKey: _key, migrationRevision: _revision, ...local } = row;
      const key = keys[index];
      if (!key) {
        // Preserve ordinary native actors outside the audited catalogue.
        // Never downgrade a mismatched or incomplete known identity.
        if (!byNative.has(nativeStoryId) && !byScript.has(scriptStoryId) && !storySections.has(row.section))
          accepted.push(local);
        continue;
      }
      if (counts.get(key) !== 1) continue;
      let current = revision(worker, key);
      if (current === undefined) continue;
      const last = previous.get(key);
      if (last?.revision === current && (!last.present || last.id !== row.id)) {
        // Contacts retain the old revision even if the same local ID reappears.
        if (reissue.run(key, worker.level, current).changes !== 1) continue;
        current++;
      }
      visible.add(key);
      previous.set(key, { id: row.id, revision: current, present: true });
      accepted.push({ ...local, storyKey: key, migrationRevision: current });
    }
    for (const [key, publication] of previous)
      if (!visible.has(key)) publication.present = false;
    const ids = new Set(accepted.map(({ id }) => id));
    return accepted.map((row) => {
      if (row.target && row.target !== 'actor' && row.target !== '-' && !ids.has(row.target)) row.target = '-';
      projectedBy.set(row, worker);
      return Object.freeze(row);
    });
  }

  function isCurrent(worker, row) {
    if (!active(worker) || projectedBy.get(row) !== worker) return false;
    if (row.storyKey === undefined) return !storySections.has(row.section) && row.migrationRevision === undefined;
    const published = publications.get(worker).get(row.storyKey);
    return published?.present === true && published.id === row.id && published.revision === row.migrationRevision &&
      entries.get(row.storyKey)?.section === row.section && Number.isSafeInteger(row.migrationRevision) &&
      revision(worker, row.storyKey) === row.migrationRevision;
  }

  return { attach, detach, keyFor, revision, inspect, pending: () => pending.all().map(publicState),
    beginTransfer, commitTransfer, cancelTransfer, project, isCurrent };
}
