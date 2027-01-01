import {openDepletion} from './depletion.mjs';
import { validPosition } from './world.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const identifier = (value, max = 64) => typeof value === 'string' &&
  value.length >= 1 && value.length <= max && !/[^A-Za-z0-9_-]/.test(value);
const integerIn = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function checkId(value) {
  if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value))
    throw new RangeError('Invalid inventory character or item ID');
}

function fail(code) {
  throw Object.assign(Error(code), { code });
}

function dropLocation(location) {
  const { level, x, y, z, containerId } = location ?? {};
  if (!identifier(level)) throw new RangeError('Invalid inventory drop level');
  if (containerId !== undefined) {
    if (!identifier(containerId, 96) || [x, y, z].some((value) => value !== undefined))
      throw new RangeError('Invalid native stash location');
    return { level, containerId };
  }
  if (!validPosition({ x, y, z })) throw new RangeError('Invalid inventory ground location');
  return { level, x, y, z };
}

function itemFrom(row) {
  const { id, section, count, ammo, condition, revision, owner, location } = row;
  return { id, section, count, ammo, condition, revision, owner, location: location ? JSON.parse(location) : null };
}

// Position, range, and native interaction authority belong to the server
// caller. The ledger enforces ownership and item state on the world connection.
export function openInventory(db, { isStockSection, isTrustedStash = () => false } = {}) {
  if (typeof isStockSection !== 'function' || typeof isTrustedStash !== 'function')
    throw new TypeError('Inventory requires a stock check and accepts an optional stash check');
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY NOT NULL,
      granted_to TEXT NOT NULL REFERENCES characters(character_id),
      section TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 16),
      ammo INTEGER NOT NULL CHECK (ammo BETWEEN 0 AND 4096),
      condition REAL NOT NULL CHECK (condition BETWEEN 0 AND 1),
      revision INTEGER NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 9007199254740991),
      owner TEXT REFERENCES characters(character_id),
      drop_level TEXT,
      location TEXT,
      CHECK ((owner IS NOT NULL AND drop_level IS NULL AND location IS NULL)
        OR (owner IS NULL AND drop_level IS NOT NULL AND location IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS inventory_owned ON inventory_items(owner, id) WHERE owner IS NOT NULL;
    CREATE INDEX IF NOT EXISTS inventory_drops ON inventory_items(drop_level, id) WHERE drop_level IS NOT NULL;
    CREATE TABLE IF NOT EXISTS inventory_requests (
      actor TEXT NOT NULL REFERENCES characters(character_id),
      request TEXT NOT NULL,
      payload TEXT NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY (actor, request)
    ) STRICT;
  `);
  const depletion=openDepletion(db);
  const findCharacter = db.prepare('SELECT 1 FROM characters WHERE character_id = ?');
  const findItem = db.prepare('SELECT * FROM inventory_items WHERE id = ?');
  const insertItem = db.prepare(`
    INSERT INTO inventory_items (id, granted_to, owner, section, count, ammo, condition)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *
  `);
  const moveItem = db.prepare(`
    UPDATE inventory_items SET owner = ?, drop_level = ?, location = ?, revision = revision + 1
    WHERE id = ? AND revision = ? RETURNING *
  `);
  const findRequest = db.prepare('SELECT payload, result FROM inventory_requests WHERE actor = ? AND request = ?');
  const saveRequest = db.prepare('INSERT INTO inventory_requests VALUES (?, ?, ?, ?)');
  const listOwned = db.prepare('SELECT * FROM inventory_items WHERE owner = ? ORDER BY id');
  const pageOwned=db.prepare(`SELECT id,section,count,ammo,condition FROM inventory_items
    WHERE owner=? AND id>? ORDER BY id LIMIT 8`);
  const listDrops = db.prepare('SELECT * FROM inventory_items WHERE drop_level = ? ORDER BY id');

  function transaction(action) {
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT inventory_mutation' : 'BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec(nested ? 'RELEASE inventory_mutation' : 'COMMIT');
      return result;
    } catch (error) {
      db.exec(nested ? 'ROLLBACK TO inventory_mutation; RELEASE inventory_mutation' : 'ROLLBACK');
      throw error;
    }
  }

  function checkCharacter(characterId) {
    if (!findCharacter.get(characterId)) fail('UNKNOWN_CHARACTER');
  }

  function checkStash(location) {
    if (location.containerId !== undefined && isTrustedStash(location.level, location.containerId) !== true)
      fail('UNTRUSTED_STASH');
  }

  function mutate(actor, request, id, revision, kind, argument) {
    checkId(actor);
    checkId(id);
    if (!identifier(request) || !integerIn(revision, 0, Number.MAX_SAFE_INTEGER - 1))
      throw new RangeError('Invalid inventory request or revision');
    const payload = JSON.stringify([kind, id, revision, argument]);
    return transaction(() => {
      const recorded = findRequest.get(actor, request);
      if (recorded) {
        if (recorded.payload !== payload) fail('REQUEST_CONFLICT');
        return { item: JSON.parse(recorded.result), replayed: true };
      }

      checkCharacter(actor);
      const current = findItem.get(id);
      if (!current) fail('UNKNOWN_ITEM');
      if (current.revision !== revision || depletion.hasConsumption(id)) fail('ITEM_CHANGED');
      let owner = actor;
      let location = null;
      if (kind === 'pickup') {
        if (current.owner !== null) fail('NOT_DROPPED');
        checkStash(JSON.parse(current.location));
      } else {
        if (current.owner !== actor) fail('NOT_OWNED');
        if (kind === 'drop') {
          checkStash(argument);
          location = argument;
          owner = null;
        } else {
          checkCharacter(argument);
          owner = argument;
        }
      }

      const row = moveItem.get(owner, location?.level ?? null, location ? JSON.stringify(location) : null, id, revision);
      if (!row) fail('ITEM_CHANGED');
      const item = itemFrom(row);
      saveRequest.run(actor, request, payload, JSON.stringify(item));
      return { item, replayed: false };
    });
  }

  return {
    depletion,
    grant(characterId, id, stock) {
      checkId(characterId);
      checkId(id);
      const { section, count, ammo, condition } = stock ?? {};
      if (
        typeof section !== 'string' || section.length < 1 || section.length > 96 || /[^A-Za-z0-9_.-]/.test(section) ||
        !integerIn(count, 1, 16) || !integerIn(ammo, 0, 4096) || !Number.isFinite(condition) ||
        condition < 0 || condition > 1
      ) throw new RangeError('Invalid inventory stock metadata');
      return transaction(() => {
        const current = findItem.get(id);
        if (current) {
          if (current.granted_to !== characterId || current.section !== section || current.count !== count ||
              current.ammo !== ammo || current.condition !== condition) fail('GRANT_CONFLICT');
          return { item: itemFrom({ ...current, owner: characterId, revision: 0, location: null }), replayed: true };
        }
        checkCharacter(characterId);
        if (isStockSection(section) !== true) fail('UNTRUSTED_STOCK');
        const boxCapacity = stockAmmoBoxCapacities[section];
        if (boxCapacity !== undefined && !integerIn(ammo, 1, boxCapacity))
          fail('INVALID_STOCK_ROUNDS');
        return { item: itemFrom(insertItem.get(id, characterId, characterId, section, count, ammo, condition)), replayed: false };
      });
    },
    drop(characterId, request, id, revision, location) {
      return mutate(characterId, request, id, revision, 'drop', dropLocation(location));
    },
    pickup(characterId, request, id, revision) {
      return mutate(characterId, request, id, revision, 'pickup');
    },
    transfer(characterId, request, id, revision, targetCharacterId) {
      checkId(targetCharacterId);
      if (characterId === targetCharacterId) throw new RangeError('Cannot transfer inventory to the same character');
      return mutate(characterId, request, id, revision, 'transfer', targetCharacterId);
    },
    page(characterId,after='') {
      checkId(characterId);
      if(after!=='') checkId(after);
      return pageOwned.all(characterId,after).map(row=>({...row}));
    },
    owned(characterId) {
      checkId(characterId);
      return listOwned.all(characterId).map(itemFrom);
    },
    drops(level) {
      if (!identifier(level)) throw new RangeError('Invalid inventory drop level');
      return listDrops.all(level).map(itemFrom);
    },
  };
}

// Generated from the Anomaly 1.5.3 system.ltx include tree by
// harness/inventory-ammo-stock.mjs. Keep this in the packaged inventory module.
export const stockAmmoBoxCapacities = Object.freeze({
  __proto__: null,
  "ammo_11.43x23_fmj": 14,
  "ammo_11.43x23_fmj_bad": 14,
  "ammo_11.43x23_fmj_verybad": 14,
  "ammo_11.43x23_hydro": 14,
  "ammo_11.43x23_hydro_bad": 14,
  "ammo_11.43x23_hydro_verybad": 14,
  "ammo_12.7x55_ap": 10,
  "ammo_12.7x55_ap_bad": 10,
  "ammo_12.7x55_ap_verybad": 10,
  "ammo_12x70_buck": 10,
  "ammo_12x70_buck_bad": 10,
  "ammo_12x70_buck_self": 10,
  "ammo_12x70_buck_verybad": 10,
  "ammo_12x76_zhekan": 10,
  "ammo_12x76_zhekan_bad": 10,
  "ammo_12x76_zhekan_heli": 10,
  "ammo_12x76_zhekan_verybad": 10,
  "ammo_4.6x30_fmj": 15,
  "ammo_4.6x30_fmj_bad": 15,
  "ammo_4.6x30_fmj_verybad": 15,
  "ammo_5.45x39_ap": 15,
  "ammo_5.45x39_ap_bad": 15,
  "ammo_5.45x39_ap_verybad": 15,
  "ammo_5.45x39_ep": 15,
  "ammo_5.45x39_ep_bad": 15,
  "ammo_5.45x39_ep_verybad": 15,
  "ammo_5.45x39_fmj": 15,
  "ammo_5.45x39_fmj_bad": 15,
  "ammo_5.45x39_fmj_verybad": 15,
  "ammo_5.56x45_ap": 15,
  "ammo_5.56x45_ap_bad": 15,
  "ammo_5.56x45_ap_verybad": 15,
  "ammo_5.56x45_fmj": 15,
  "ammo_5.56x45_fmj_bad": 15,
  "ammo_5.56x45_fmj_verybad": 15,
  "ammo_5.56x45_ss190": 15,
  "ammo_5.56x45_ss190_bad": 15,
  "ammo_5.56x45_ss190_verybad": 15,
  "ammo_5.7x28_ss190": 15,
  "ammo_5.7x28_ss190_bad": 15,
  "ammo_5.7x28_ss190_verybad": 15,
  "ammo_5.7x28_ss195": 15,
  "ammo_5.7x28_ss195_bad": 15,
  "ammo_5.7x28_ss195_verybad": 15,
  "ammo_7.62x25_p": 16,
  "ammo_7.62x25_p_bad": 16,
  "ammo_7.62x25_p_verybad": 16,
  "ammo_7.62x25_ps": 16,
  "ammo_7.62x25_ps_bad": 16,
  "ammo_7.62x25_ps_verybad": 16,
  "ammo_7.62x39_ap": 15,
  "ammo_7.62x39_ap_bad": 15,
  "ammo_7.62x39_ap_verybad": 15,
  "ammo_7.62x54_7h1": 10,
  "ammo_7.62x54_7h1_bad": 10,
  "ammo_7.62x54_7h1_verybad": 10,
  "ammo_7.92x33_ap": 15,
  "ammo_7.92x33_ap_bad": 15,
  "ammo_7.92x33_ap_verybad": 15,
  "ammo_9x18_ap": 16,
  "ammo_9x18_ap_bad": 16,
  "ammo_9x18_ap_verybad": 16,
  "ammo_9x18_fmj": 16,
  "ammo_9x18_fmj_bad": 16,
  "ammo_9x18_fmj_verybad": 16,
  "ammo_9x18_pmm": 16,
  "ammo_9x18_pmm_bad": 16,
  "ammo_9x18_pmm_verybad": 16,
  "ammo_9x19_ap": 15,
  "ammo_9x19_ap_bad": 15,
  "ammo_9x19_ap_verybad": 15,
  "ammo_9x19_fmj": 15,
  "ammo_9x19_fmj_bad": 15,
  "ammo_9x19_fmj_verybad": 15,
  "ammo_9x19_pbp": 15,
  "ammo_9x19_pbp_bad": 15,
  "ammo_9x19_pbp_verybad": 15,
  "ammo_9x39_ap": 15,
  "ammo_9x39_ap_bad": 15,
  "ammo_9x39_ap_verybad": 15,
  "ammo_9x39_pab9": 15,
  "ammo_9x39_pab9_bad": 15,
  "ammo_9x39_pab9_verybad": 15,
  "ammo_batteries": 1,
  "ammo_batteries_ccell": 1,
  "ammo_batteries_dead": 1,
  "ammo_gauss": 8,
  "ammo_gauss_bad": 8,
  "ammo_gauss_cardan": 6,
  "ammo_gauss_verybad": 8,
  "ammo_knife": 1,
  "ammo_knife_2": 1,
  "ammo_knife_3": 1,
  "ammo_knife_4": 1,
  "ammo_knife_5": 1,
  "ammo_magnum_300": 10,
  "ammo_magnum_300_bad": 10,
  "ammo_magnum_300_verybad": 10,
  "ammo_pkm_100": 50,
  "ammo_pkm_100_bad": 50,
  "ammo_pkm_100_verybad": 50,
});
