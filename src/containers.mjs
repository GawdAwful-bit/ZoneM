import { randomUUID } from 'node:crypto';
import { openInventory } from './inventory.mjs';

export const CONTAINER_SCHEMA_VERSION = 1;
const MAX_REVISION = Number.MAX_SAFE_INTEGER;
const MAX_MOVES = 64;
const characterIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const identifier = (value, max) => typeof value === 'string' &&
  value.length > 0 && value.length <= max && !/[^A-Za-z0-9_-]/.test(value);
const version = (value) => Number.isSafeInteger(value) && value >= 0;
const keyFor = ({ worldId, level, containerId }) => JSON.stringify([worldId, level, containerId]);

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function checkId(value) {
  if (typeof value !== 'string' || value.length !== 36 || !characterIdPattern.test(value))
    throw new RangeError('Invalid container character or item ID');
}

function transaction(db, action, write = true) {
  const nested = db.isTransaction;
  if (nested && !write) return action();
  db.exec(nested ? 'SAVEPOINT containers_mutation' : write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = action();
    db.exec(nested ? 'RELEASE containers_mutation' : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO containers_mutation; RELEASE containers_mutation' : 'ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], error.message);
      }
    }
    throw error;
  }
}

// Match legacy inventory.drop stash locations while ignoring ground locations
// and malformed or inconsistent rows.
function stashId(prefix = '') {
  const location = `${prefix}location`;
  return `CASE WHEN json_valid(${location}) THEN
    CASE WHEN json_extract(${location}, '$.level') = ${prefix}drop_level
      AND json_type(${location}, '$.containerId') = 'text'
      AND json_type(${location}, '$.x') IS NULL
      AND json_type(${location}, '$.y') IS NULL
      AND json_type(${location}, '$.z') IS NULL
      THEN json_extract(${location}, '$.containerId') END
  END`;
}

function matchesStash(row) {
  return `level = ${row}.drop_level AND container_id = (${stashId(`${row}.`)})`;
}

function initialize(db) {
  return transaction(db, () => {
    const metadata = db.prepare('SELECT value FROM world_meta WHERE key = ?');
    const worldId = metadata.get('world_id')?.value;
    if (typeof worldId !== 'string' || !/^[a-f0-9]{32}$/.test(worldId)) fail('INVALID_WORLD_ID');
    const installed = metadata.get('containers_schema')?.value;
    const installedWorld = metadata.get('containers_world')?.value;
    if (installed !== undefined || installedWorld !== undefined) {
      if (installed !== String(CONTAINER_SCHEMA_VERSION)) fail('UNSUPPORTED_CONTAINER_SCHEMA');
      if (installedWorld !== worldId) fail('CONTAINER_WORLD_MISMATCH');
      return worldId;
    }

    db.exec(`
      CREATE TABLE inventory_containers (
        world_id TEXT NOT NULL,
        level TEXT NOT NULL,
        container_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND ${MAX_REVISION}),
        PRIMARY KEY (world_id, level, container_id)
      ) STRICT;
      CREATE INDEX inventory_stash_locations ON inventory_items(drop_level, (${stashId()}), id)
        WHERE drop_level IS NOT NULL;
    `);

    const records = [
      ['insert', 'AFTER INSERT', matchesStash('NEW')],
      ['delete', 'AFTER DELETE', matchesStash('OLD')],
      ['update', 'AFTER UPDATE OF location, drop_level, section, count, ammo, condition',
        `(${matchesStash('OLD')}) OR (${matchesStash('NEW')})`,
        `WHEN OLD.location IS NOT NEW.location OR OLD.drop_level IS NOT NEW.drop_level
          OR OLD.section IS NOT NEW.section OR OLD.count IS NOT NEW.count
          OR OLD.ammo IS NOT NEW.ammo OR OLD.condition IS NOT NEW.condition`],
    ];
    for (const [name, event, condition, when = ''] of records) {
      db.exec(`
        CREATE TRIGGER inventory_stash_${name} ${event} ON inventory_items ${when}
        BEGIN
          UPDATE inventory_containers SET revision = revision + 1
          WHERE world_id = (SELECT value FROM world_meta WHERE key = 'world_id')
            AND (${condition});
        END;
      `);
    }
    db.prepare('INSERT INTO world_meta (key, value) VALUES (?, ?), (?, ?)')
      .run('containers_schema', String(CONTAINER_SCHEMA_VERSION), 'containers_world', worldId);
    return worldId;
  });
}

/** Open on the existing world/inventory connection. Policy receives current server context from the caller. */
export function openContainers(db, { authorize = () => false } = {}) {
  if (typeof authorize !== 'function') throw new TypeError('Invalid container authorization policy');
  const worldId = initialize(db);
  const readContainer = db.prepare(`
    SELECT revision FROM inventory_containers WHERE world_id = ? AND level = ? AND container_id = ?
  `);
  const registerContainer = db.prepare(`
    INSERT INTO inventory_containers (world_id, level, container_id) VALUES (?, ?, ?)
    ON CONFLICT (world_id, level, container_id) DO NOTHING
  `);
  const findCharacter = db.prepare('SELECT 1 FROM characters WHERE character_id = ?');
  const findItem = db.prepare(`
    SELECT owner, drop_level, revision, (${stashId()}) AS containerId FROM inventory_items WHERE id = ?
  `);
  const listItems = db.prepare(`
    SELECT id, owner, section, count, ammo, condition, revision, location
    FROM inventory_items WHERE drop_level = ? AND (${stashId()}) = ? ORDER BY id
  `);
  const findRequest = db.prepare('SELECT payload, result FROM inventory_requests WHERE actor = ? AND request = ?');
  const saveRequest = db.prepare('INSERT INTO inventory_requests (actor, request, payload, result) VALUES (?, ?, ?, ?)');
  const inventory = openInventory(db, {
    isStockSection: () => false,
    isTrustedStash: (level, containerId) => Boolean(readContainer.get(worldId, level, containerId)),
  });

  function reference(value) {
    const { worldId: supplied, level, containerId } = value ?? {};
    if (supplied !== worldId) fail('CONTAINER_WORLD_MISMATCH');
    if (!identifier(level, 64) || !identifier(containerId, 96)) throw new RangeError('Invalid container identity');
    return { worldId, level, containerId };
  }

  function container(ref) {
    const row = readContainer.get(worldId, ref.level, ref.containerId);
    if (!row) fail('UNKNOWN_CONTAINER');
    return { worldId, level: ref.level, containerId: ref.containerId, revision: row.revision };
  }

  function register(value) {
    const ref = reference(value);
    return transaction(db, () => {
      registerContainer.run(worldId, ref.level, ref.containerId);
      return container(ref);
    });
  }

  function checkEndpoint(actor, endpoint, action, context, itemId) {
    if (endpoint.characterId && !findCharacter.get(endpoint.characterId)) fail('UNKNOWN_CHARACTER');
    if (authorize({ actor, endpoint: { ...endpoint }, action, context, itemId }) !== true)
      fail('CONTAINER_ACCESS_DENIED');
  }

  function list(actor, value, context) {
    checkId(actor);
    const ref = reference(value);
    return transaction(db, () => {
      if (!findCharacter.get(actor)) fail('UNKNOWN_CHARACTER');
      const state = container(ref);
      checkEndpoint(actor, ref, 'list', context);
      const items = listItems.all(ref.level, ref.containerId)
        .map(({ location, ...item }) => ({ ...item, location: JSON.parse(location) }));
      return { container: state, items };
    }, false);
  }

  function endpoint(value, expected) {
    if (Object.hasOwn(value ?? {}, 'characterId')) {
      checkId(value.characterId);
      if (Object.keys(value).length !== 1) throw new RangeError('Invalid character endpoint');
      return { characterId: value.characterId };
    }
    const ref = reference(value);
    if (!version(value.revision)) throw new RangeError('Invalid container revision');
    const key = keyFor(ref);
    const old = expected.get(key);
    if (old && old.revision !== value.revision) throw new RangeError('Inconsistent container revisions');
    expected.set(key, { ...ref, revision: value.revision });
    return ref;
  }

  function transfer(actor, request, changes, context) {
    checkId(actor);
    if (!identifier(request, 64) || !Array.isArray(changes) || changes.length < 1 || changes.length > MAX_MOVES)
      throw new RangeError('Invalid container request or transfer batch');

    const expected = new Map();
    const ids = new Set();
    const moves = Array.from(changes, (change) => {
      const { itemId, revision, from, to } = change ?? {};
      checkId(itemId);
      if (!version(revision) || revision === MAX_REVISION || ids.has(itemId))
        throw new RangeError('Invalid or duplicate inventory lot in container request');
      ids.add(itemId);
      const source = endpoint(from, expected);
      const destination = endpoint(to, expected);
      if ((!source.characterId && !destination.characterId) ||
          (source.characterId && source.characterId === destination.characterId))
        throw new RangeError('Invalid source and destination');
      return { itemId, revision, from: source, to: destination };
    });
    const payload = JSON.stringify(['container-transfer', CONTAINER_SCHEMA_VERSION, moves, [...expected.values()]]);

    return transaction(db, () => {
      const receipt = findRequest.get(actor, request);
      if (receipt) {
        if (receipt.payload !== payload) fail('REQUEST_CONFLICT');
        return { ...JSON.parse(receipt.result), replayed: true };
      }
      if (!findCharacter.get(actor)) fail('UNKNOWN_CHARACTER');

      for (const ref of expected.values()) {
        if (container(ref).revision !== ref.revision) fail('CONTAINER_CHANGED');
      }
      for (const { itemId, revision, from, to } of moves) {
        checkEndpoint(actor, from, 'remove', context, itemId);
        checkEndpoint(actor, to, 'add', context, itemId);
        const current = findItem.get(itemId);
        if (!current) fail('UNKNOWN_ITEM');
        if (current.revision !== revision) fail('ITEM_CHANGED');
        if (from.characterId) {
          if (current.owner !== from.characterId) fail('NOT_OWNED');
        } else if (current.owner !== null || current.drop_level !== from.level || current.containerId !== from.containerId) {
          fail('NOT_IN_CONTAINER');
        }
      }

      const items = moves.map(({ itemId, revision, from, to }) => {
        // The outer receipt is the public retry key. Each nested inventory
        // operation gets its own private key in the existing receipt ledger.
        const step = randomUUID();
        if (!from.characterId) return inventory.pickup(to.characterId, step, itemId, revision).item;
        if (to.characterId) return inventory.transfer(from.characterId, step, itemId, revision, to.characterId).item;
        return inventory.drop(from.characterId, step, itemId, revision, {
          level: to.level, containerId: to.containerId,
        }).item;
      });
      const result = { items, containers: [...expected.values()].map(container) };
      saveRequest.run(actor, request, payload, JSON.stringify(result));
      return { ...result, replayed: false };
    });
  }

  return { worldId, register, list, transfer };
}
