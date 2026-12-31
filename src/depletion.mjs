import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_COUNT = 16;
const MAX_AMMO_PER_BOX = 4096;
const identifier = (value, max, invalid) => typeof value === 'string' &&
  value.length >= 1 && value.length <= max && !invalid.test(value);

function checkId(value) {
  if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value))
    throw new RangeError('Invalid depletion character or item ID');
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function capacity(item) {
  return item.section.startsWith('ammo_') ? item.count * item.ammo : item.count;
}

function projectionId(id, part, count, ammo) {
  const bytes = createHash('sha256')
    .update(JSON.stringify(['zonem-depletion-1', id, part, count, ammo]))
    .digest().subarray(0, 16);
  // The native delivery protocol accepts UUIDs in the same v4 shape as grants.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  // Reserve one bit for the part so both children of a split differ, even
  // independently of the hash. Avoid reusing the immutable grant's ID.
  bytes[15] = (bytes[15] & 0xfe) | (part === 'partial' ? 1 : 0);
  if (bytes.toString('hex') === id.replaceAll('-', '')) bytes[15] ^= 2;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function transaction(db, action) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT inventory_depletion' : 'BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec(nested ? 'RELEASE inventory_depletion' : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO inventory_depletion; RELEASE inventory_depletion' : 'ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], error.message);
      }
    }
    throw error;
  }
}

/** Open on the world database after the inventory ledger has been initialized. */
export function openDepletion(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_consumption (
      item_id TEXT PRIMARY KEY NOT NULL REFERENCES inventory_items(id),
      units INTEGER NOT NULL CHECK (units BETWEEN 1 AND ${MAX_COUNT * MAX_AMMO_PER_BOX})
    ) STRICT;
  `);
  const findCharacter = db.prepare('SELECT 1 FROM characters WHERE character_id = ?');
  const findRequest = db.prepare('SELECT payload, result FROM inventory_requests WHERE actor = ? AND request = ?');
  const saveRequest = db.prepare('INSERT INTO inventory_requests (actor, request, payload, result) VALUES (?, ?, ?, ?)');
  const ownedBySection = db.prepare(`
    SELECT item.id, item.section, item.count, item.ammo, COALESCE(used.units, 0) AS spent
    FROM inventory_items AS item
    LEFT JOIN inventory_consumption AS used ON used.item_id = item.id
    WHERE item.owner = ? AND item.section = ? ORDER BY item.id
  `);
  const findItem = db.prepare(`
    SELECT item.section, item.count, item.ammo, item.condition, COALESCE(used.units, 0) AS spent
    FROM inventory_items AS item LEFT JOIN inventory_consumption AS used ON used.item_id = item.id
    WHERE item.id = ?
  `);
  const findConsumption = db.prepare('SELECT 1 FROM inventory_consumption WHERE item_id = ?');
  const addConsumption = db.prepare(`
    INSERT INTO inventory_consumption (item_id, units) VALUES (?, ?)
    ON CONFLICT (item_id) DO UPDATE SET units = units + excluded.units
  `);

  function consume(characterId, section, units, requestId, nativeRun) {
    checkId(characterId);
    if (!identifier(section, 96, /[^A-Za-z0-9_.-]/) ||
        !Number.isSafeInteger(units) || units <= 0 ||
        !identifier(requestId, 64, /[^A-Za-z0-9_-]/))
      throw new RangeError('Invalid inventory consumption request');

    if (nativeRun !== undefined && !identifier(nativeRun, 64, /[^A-Za-z0-9_-]/))
      throw new RangeError('Invalid native use scope');
    const payload = JSON.stringify(['consume', section, units, ...(nativeRun ? [nativeRun] : [])]);
    return transaction(db, () => {
      const receipt = findRequest.get(characterId, requestId);
      if (receipt) {
        if (receipt.payload !== payload) fail('REQUEST_CONFLICT');
        return { ...JSON.parse(receipt.result), replayed: true };
      }
      if (!findCharacter.get(characterId)) fail('UNKNOWN_CHARACTER');

      const allocations = [];
      let needed = units;
      for (const item of ownedBySection.iterate(characterId, section)) {
        const available = capacity(item) - item.spent;
        if (available <= 0) continue;
        const used = Math.min(needed, available);
        allocations.push({ id: item.id, units: used });
        needed -= used;
        if (!needed) break;
      }
      if (needed) fail('INSUFFICIENT_UNITS');

      for (const used of allocations) addConsumption.run(used.id, used.units);
      const result = { section, units, allocations };
      saveRequest.run(characterId, requestId, payload, JSON.stringify(result));
      return { ...result, replayed: false };
    });
  }

  function remaining(item) {
    checkId(item?.id);
    const base = findItem.get(item.id);
    if (!base) fail('UNKNOWN_ITEM');
    if (item.section !== base.section || item.count !== base.count || item.ammo !== base.ammo ||
        item.condition !== base.condition) fail('ITEM_CHANGED');
    if (!base.spent) return [{ ...item }];

    const left = capacity(base) - base.spent;
    if (left <= 0) return [];
    const project = (part, count, ammo) => ({
      ...item,
      id: projectionId(item.id, part, count, ammo),
      count,
      ammo,
    });
    if (!base.section.startsWith('ammo_')) return [project('full', left, base.ammo)];
    const boxes = Math.floor(left / base.ammo);
    const rounds = left % base.ammo;
    const result = [];
    if (boxes) result.push(project('full', boxes, base.ammo));
    if (rounds) result.push(project('partial', 1, rounds));
    return result;
  }

  function hasConsumption(id) {
    checkId(id);
    return Boolean(findConsumption.get(id));
  }

  return { consume, remaining, hasConsumption };
}
