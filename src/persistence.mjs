import { randomUUID } from 'node:crypto';
import { validPosition, validYaw } from './world.mjs';

const level = 'l01_escape';
const home = { x: -221.33, y: -19.9432, z: -168.18204 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const RETURN_MS = 5 * 60 * 1000;

// A character belongs to one authenticated principal on one server. Game
// process IDs, session UUIDs and editable display names are never lookup keys.
export function openWorld(db) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS world_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT OR IGNORE INTO world_meta VALUES ('world_id',lower(hex(randomblob(16)))), ('schema','1');
    CREATE TABLE IF NOT EXISTS characters (
      player TEXT PRIMARY KEY, character_id TEXT UNIQUE NOT NULL,
      level TEXT NOT NULL,x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL,yaw REAL NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS world_items (
      id TEXT PRIMARY KEY, revision INTEGER NOT NULL, owner TEXT,
      x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL, return_at INTEGER
    );
    COMMIT;`);
  if (db.prepare("SELECT value FROM world_meta WHERE key='schema'").get().value !== '1')
    throw Error('Unsupported ZoneM world schema');
  const worldId = db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get().value;
  db.prepare("INSERT OR IGNORE INTO world_meta VALUES ('epoch',?)").run(String(Date.now()));
  const epoch = Number(db.prepare("SELECT value FROM world_meta WHERE key='epoch'").get().value);
  if (!Number.isSafeInteger(epoch) || epoch <= 0) throw Error('Invalid world epoch');
  function clock(now = Date.now()) {
    // Match Anomaly's six game seconds per wall second, even with zero players.
    const elapsed = Math.max(0, Math.floor((now - epoch) / 10000));
    const minute = (600 + elapsed) % 1440;
    const weather = ['w_clear1', 'w_partly1', 'w_cloudy1', 'w_clear2'][Math.floor(elapsed / 120) % 4];
    return { type: 'clock', minute, weather };
  }
  const find = db.prepare('SELECT * FROM characters WHERE player=?');
  const record = db.prepare(`INSERT INTO characters VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(player) DO UPDATE SET level=excluded.level,x=excluded.x,y=excluded.y,z=excluded.z,
      yaw=excluded.yaw,updated=excluded.updated WHERE character_id=excluded.character_id`);
  function character(player) {
    const row = find.get(player);
    if (!row) return { id: randomUUID() };
    const { x, y, z, yaw } = row;
    if (row.level !== level || !validPosition(row) || !validYaw(row))
      throw Error('Invalid saved character position');
    return { id: row.character_id, spawn: { level, x, y, z, yaw } };
  }
  function checkpoint(sessions) {
    const dirty = [];
    for (const s of sessions) if (s.characterId && s.saved !== s.pose) dirty.push(s);
    if (!dirty.length) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = Date.now();
      for (const { pose: p, characterId } of dirty) {
        if (!record.run(p.id, characterId, p.level, p.x, p.y, p.z, p.yaw ?? 0, now).changes)
          throw Error('Character identity changed');
      }
      db.exec('COMMIT');
      for (const s of dirty) s.saved = s.pose;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // One neutral item exercises ownership and spatial interactions without
  // inserting or deleting anything in Anomaly's local inventory.
  db.prepare("INSERT OR IGNORE INTO world_items VALUES ('case',1,NULL,?,?,?,NULL)").run(
    home.x,
    home.y,
    home.z,
  );
  const read = db.prepare("SELECT revision,owner,x,y,z,return_at FROM world_items WHERE id='case'");
  const update = db.prepare(`UPDATE world_items SET revision=revision+1,owner=?,x=?,y=?,z=?,return_at=?
    WHERE id='case' AND revision=?`);
  let item = read.get();
  function assign(owner, pos, until) {
    const success = update.run(owner, pos.x, pos.y, pos.z, until, item.revision).changes;
    item = read.get();
    return !!success;
  }
  function supply() {
    const { revision, owner, x, y, z } = item;
    return { type: 'supply', revision, owner, x, y, z };
  }
  function interact(p, request, players, now = Date.now(), geometry) {
    const { revision, action, target } = request;
    if (revision !== item.revision) return 'STALE_ITEM';
    if (action === 'take') {
      if (item.owner !== null) return 'OCCUPIED';
      if (distance(p, item) > 2.5 || (geometry && !geometry.allows(p, item))) return 'TOO_FAR';
      return assign(p.id, p, now + RETURN_MS) ? 'TAKEN' : 'STALE_ITEM';
    }
    if (item.owner !== p.id) return 'NOT_OWNER';
    if (action === 'drop') return assign(null, p, now + RETURN_MS) ? 'DROPPED' : 'STALE_ITEM';
    if (action !== 'give') return 'INVALID_ACTION';
    const other = players.get(target)?.pose;
    if (
      !other ||
      other.id === p.id ||
      other.level !== p.level ||
      distance(p, other) > 3 ||
      (geometry && !geometry.allows(p, other))
    )
      return 'TOO_FAR';
    return assign(target, other, now + RETURN_MS) ? 'GIVEN' : 'STALE_ITEM';
  }
  function maintain(players, now = Date.now()) {
    if (item.return_at === null) return false;
    if (item.owner && players.has(item.owner)) {
      if (item.return_at - now < RETURN_MS - 15000) {
        db.prepare("UPDATE world_items SET return_at=? WHERE id='case' AND revision=?").run(
          now + RETURN_MS,
          item.revision,
        );
        item = read.get();
      }
      return false;
    }
    return now >= item.return_at && assign(null, home, null);
  }
  return { worldId, character, checkpoint, supply, interact, maintain, clock };
}
