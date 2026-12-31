const PM_CAPACITY = 8;
const MAX_RESERVE = 100000; // Current scene observation bound.
const MAX_DROP_ROUNDS = 16;
const initial = Object.freeze({ loaded: PM_CAPACITY, reserve: 32, condition: 1 });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function checkCharacterId(id) {
  if (typeof id !== 'string' || id.length !== 36 || !uuid.test(id))
    throw new RangeError('Invalid loadout character ID');
}

function integerIn(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function matches(state, observed) {
  return state && state.loaded === observed.loaded && state.reserve === observed.reserve &&
    state.condition === observed.condition;
}

function transaction(db, action) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT pm_loadout' : 'BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec(nested ? 'RELEASE pm_loadout' : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO pm_loadout; RELEASE pm_loadout' : 'ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], error.message);
      }
    }
    throw error;
  }
}

/** Open on the world database after creating the characters table. */
export function openLoadouts(db) {
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS pm_loadouts (
      character_id TEXT PRIMARY KEY NOT NULL REFERENCES characters(character_id),
      loaded INTEGER NOT NULL CHECK (loaded BETWEEN 0 AND ${PM_CAPACITY}),
      reserve INTEGER NOT NULL CHECK (reserve BETWEEN 0 AND ${MAX_RESERVE}),
      condition REAL NOT NULL CHECK (condition BETWEEN 0 AND 1)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pm_loadout_credits (
      source TEXT NOT NULL CHECK (source IN ('drop', 'loot')),
      id TEXT NOT NULL,
      character_id TEXT NOT NULL REFERENCES characters(character_id),
      count INTEGER NOT NULL CHECK (count BETWEEN 1 AND ${MAX_RESERVE}),
      PRIMARY KEY (source, id)
    ) STRICT;
  `));
  const findCharacter = db.prepare('SELECT 1 FROM characters WHERE character_id = ?');
  const findState = db.prepare('SELECT loaded, reserve, condition FROM pm_loadouts WHERE character_id = ?');
  const saveState = db.prepare(`
    INSERT INTO pm_loadouts (character_id, loaded, reserve, condition) VALUES (?, ?, ?, ?)
    ON CONFLICT (character_id) DO UPDATE
      SET loaded = excluded.loaded, reserve = excluded.reserve, condition = excluded.condition
  `);
  const findCredit = db.prepare('SELECT character_id, count FROM pm_loadout_credits WHERE source = ? AND id = ?');
  const saveCredit = db.prepare('INSERT INTO pm_loadout_credits (source, id, character_id, count) VALUES (?, ?, ?, ?)');

  function baseline(characterId) {
    if (!findCharacter.get(characterId)) fail('UNKNOWN_CHARACTER');
    return { ...initial };
  }

  function write(characterId, state) {
    saveState.run(characterId, state.loaded, state.reserve, state.condition);
    return state;
  }

  function get(characterId) {
    checkCharacterId(characterId);
    const saved = findState.get(characterId);
    if (saved) return { ...saved };
    return transaction(db, () => {
      const existing = findState.get(characterId);
      return existing ? { ...existing } : write(characterId, baseline(characterId));
    });
  }

  function observe(characterId, observation) {
    checkCharacterId(characterId);
    const { loaded, reserve, condition } = observation ?? {};
    if (!integerIn(loaded, 0, PM_CAPACITY) || !integerIn(reserve, 0, MAX_RESERVE) ||
        !Number.isFinite(condition) || condition < 0 || condition > 1) return false;

    const approved = { loaded, reserve, condition };
    if (matches(findState.get(characterId), approved)) return approved;

    return transaction(db, () => {
      const saved = findState.get(characterId);
      const previous = saved ?? baseline(characterId);
      if (loaded + reserve > previous.loaded + previous.reserve || condition > previous.condition) return false;
      return matches(saved, approved) ? approved : write(characterId, approved);
    });
  }

  function addRounds(characterId, source, id, count) {
    checkCharacterId(characterId);
    if (typeof id !== 'string' || id.length < 1 || id.length > 64 || /[^A-Za-z0-9_-]/.test(id) ||
        !integerIn(count, 1, source === 'drop' ? MAX_DROP_ROUNDS : MAX_RESERVE))
      throw new RangeError('Invalid loadout credit ID or count');

    return transaction(db, () => {
      const receipt = findCredit.get(source, id);
      if (receipt && (receipt.character_id !== characterId || receipt.count !== count)) fail('CREDIT_CONFLICT');
      const saved = findState.get(characterId);
      if (receipt) {
        if (!saved) fail('MISSING_LOADOUT');
        return { ...saved, replayed: true };
      }
      const before = saved ?? baseline(characterId);
      const reserve = before.reserve + count;
      if (reserve > MAX_RESERVE) fail('RESERVE_LIMIT');
      const approved = write(characterId, { ...before, reserve });
      saveCredit.run(source, id, characterId, count);
      return { ...approved, replayed: false };
    });
  }

  return {
    get,
    observe,
    take(characterId, requestId, count) {
      return addRounds(characterId, 'drop', requestId, count);
    },
    credit(characterId, receiptId, count) {
      return addRounds(characterId, 'loot', receiptId, count);
    },
  };
}
