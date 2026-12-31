import { openInventory } from './inventory.mjs';
import { openLoot } from './loot.mjs';
import { randomUUID } from 'node:crypto';
import { validPosition, validYaw } from './world.mjs';

const levels = new Set(['l01_escape','l02_garbage','l03_agroprom','k01_darkscape']);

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
    if (!levels.has(row.level) || !validPosition(row) || !validYaw(row))
      throw Error('Invalid saved character position');
    return { id: row.character_id, spawn: { level: row.level, x, y, z, yaw } };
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

  const loot=openLoot(db);
  // The trusted host adapter has already matched an actual native item to the
  // authenticated looter. No client inventory observation can credit a lot.
  let confirming;
  const inventory=openInventory(db,{isStockSection:section=>section===confirming});
  function confirmLoot(characterId,grant) {
    db.exec('SAVEPOINT native_item');
    try {
      const status=loot.enqueue(characterId,grant);
      confirming=grant.section;
      const {id,...item}=grant;
      inventory.grant(characterId,id,item);
      db.exec('RELEASE native_item');
      return status;
    } catch(error) {
      db.exec('ROLLBACK TO native_item; RELEASE native_item');
      throw error;
    } finally { confirming=undefined; }
  }
  return { worldId, character, checkpoint, clock, loot, confirmLoot, inventory };
}
