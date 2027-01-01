const receiptId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId = (id) => typeof id === 'string' && id.length === 36 && receiptId.test(id);
const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function checkCharacter(characterId) {
  if (!validId(characterId)) throw new RangeError('Invalid loot character ID');
}

// Call after openWorld on its existing connection. Only trusted, validated host
// results belong here. Clients can acknowledge receipt IDs but cannot create them.
export function openLoot(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loot_receipts (
      ordinal INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      character_id TEXT NOT NULL REFERENCES characters(character_id),
      section TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 16),
      condition REAL NOT NULL CHECK (condition BETWEEN 0 AND 1),
      ammo INTEGER NOT NULL CHECK (ammo BETWEEN 0 AND 100),
      acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS loot_receipts_pending
      ON loot_receipts (character_id, ordinal) WHERE acknowledged = 0;
  `);
  const insert = db.prepare(`
    INSERT INTO loot_receipts (id, character_id, section, count, condition, ammo)
      SELECT ?, character_id, ?, ?, ?, ? FROM characters WHERE character_id = ?
      ON CONFLICT(id) DO NOTHING
  `);
  const find = db.prepare(`
    SELECT character_id, section, count, condition, ammo, acknowledged FROM loot_receipts WHERE id = ?
  `);
  const pendingRows = `
    SELECT r.id, r.section, r.count, r.condition, r.ammo FROM loot_receipts AS r
      WHERE r.character_id = ? AND r.acknowledged = 0
  `;
  const deliveryOrder = 'ORDER BY r.ordinal LIMIT ?';
  const list = db.prepare(`${pendingRows} ${deliveryOrder}`);
  const hasInventory = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = 'inventory_items'");
  let listCurrent;

  function deliveryQuery() {
    if (listCurrent) return listCurrent;
    // openWorld initializes the inventory tables after constructing this queue.
    if (!hasInventory.get()) return list;
    // Once an inventory lot moves, its original claim cannot deliver it
    // again. The current owner's inventory projection handles later moves.
    listCurrent = db.prepare(`
      ${pendingRows}
      AND NOT EXISTS (
        SELECT 1 FROM main.inventory_items AS i
        WHERE i.id = r.id AND (i.owner IS NOT r.character_id OR i.revision <> 0)
      )
      ${deliveryOrder}
    `);
    return listCurrent;
  }
  const ack = db.prepare(`
    UPDATE loot_receipts SET acknowledged = 1
      WHERE character_id = ? AND acknowledged = 0 AND id IN (SELECT value FROM json_each(?))
  `);

  return {
    enqueue(characterId, grant) {
      checkCharacter(characterId);
      const { id, section, count, condition, ammo } = grant ?? {};
      if (
        !validId(id) || typeof section !== 'string' || section.length < 1 || section.length > 96 ||
        /[^a-zA-Z0-9_.-]/.test(section) || !integerIn(count, 1, 16) ||
        !Number.isFinite(condition) || condition < 0 || condition > 1 || !integerIn(ammo, 0, 100)
      ) throw new RangeError('Invalid confirmed loot grant');

      if (insert.run(id, section, count, condition, ammo, characterId).changes) return 'queued';
      const old = find.get(id);
      if (!old) throw Error('Loot character has not been checkpointed');
      if (
        old.character_id !== characterId || old.section !== section || old.count !== count ||
        old.condition !== condition || old.ammo !== ammo
      ) throw Error('Loot receipt conflicts with a previous grant');
      return old.acknowledged ? 'acknowledged' : 'pending';
    },
    pending(characterId, limit = 8) {
      checkCharacter(characterId);
      if (!integerIn(limit, 1, 16)) throw new RangeError('Invalid loot delivery batch size');
      return deliveryQuery().all(characterId, limit).map((row) => ({ ...row }));
    },
    acknowledge(characterId, ids) {
      checkCharacter(characterId);
      if (!Array.isArray(ids) || ids.length > 32) throw new RangeError('Invalid loot acknowledgements');
      for (const id of ids) {
        if (!validId(id)) throw new RangeError('Invalid loot acknowledgement ID');
      }
      return ids.length ? ack.run(characterId, JSON.stringify(ids)).changes : 0;
    },
  };
}
