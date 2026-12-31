const sections = ['medkit', 'medkit_army', 'medkit_scientic'];
const sectionConstraint = sections.map((section) => `'${section}'`).join(', ');
const MAX_USES_PER_KIT = 2;
const MAX_BALANCE = Number.MAX_SAFE_INTEGER;
const RESCUE_HEALTH = 1;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validCharacterId = (id) => typeof id === 'string' && id.length === 36 && uuid.test(id);

function checkCharacterId(id) {
  if (!validCharacterId(id))
    throw new RangeError('Invalid medical character ID');
}

function observedBalances(value) {
  try {
    if (!value || typeof value !== 'object') return;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return;
    if (Reflect.ownKeys(value).length !== sections.length) return;
    const observed = {};
    for (const section of sections) {
      const field = Object.getOwnPropertyDescriptor(value, section);
      if (!field?.enumerable || !Object.hasOwn(field, 'value') ||
          !Number.isSafeInteger(field.value) || field.value < 0) return;
      observed[section] = field.value === 0 ? 0 : field.value;
    }
    return observed;
  } catch {
    return;
  }
}

function checkSection(section) {
  if (!sections.includes(section)) throw new RangeError('Invalid medical section');
}

function checkKey(key) {
  if (typeof key !== 'string' || key.length < 1 || key.length > 64 || /[^A-Za-z0-9_-]/.test(key))
    throw new RangeError('Invalid medical receipt or offer token');
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function transaction(db, action) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT medical_mutation' : 'BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec(nested ? 'RELEASE medical_mutation' : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO medical_mutation; RELEASE medical_mutation' : 'ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], error.message);
      }
    }
    throw error;
  }
}

/** Open after the world has created its characters and character_vitals tables. */
export function openMedical(db) {
  const findCharacter = db.prepare('SELECT 1 FROM characters WHERE character_id = ?');
  const readVitals = db.prepare('SELECT hp, recover_at AS recoverAt FROM character_vitals WHERE character_id = ?');

  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS medical_balances (
      character_id TEXT NOT NULL REFERENCES characters(character_id),
      section TEXT NOT NULL CHECK (section IN (${sectionConstraint})),
      uses INTEGER NOT NULL CHECK (uses BETWEEN 0 AND ${MAX_BALANCE}),
      PRIMARY KEY (character_id, section)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS medical_grants (
      receipt_id TEXT PRIMARY KEY NOT NULL,
      character_id TEXT NOT NULL REFERENCES characters(character_id),
      section TEXT NOT NULL CHECK (section IN (${sectionConstraint})),
      uses INTEGER NOT NULL CHECK (uses BETWEEN 1 AND ${MAX_USES_PER_KIT})
    ) STRICT;
    CREATE TABLE IF NOT EXISTS medical_aid_receipts (
      token TEXT PRIMARY KEY NOT NULL,
      donor_id TEXT NOT NULL REFERENCES characters(character_id),
      patient_id TEXT NOT NULL REFERENCES characters(character_id),
      section TEXT NOT NULL CHECK (section IN (${sectionConstraint})),
      CHECK (donor_id <> patient_id)
    ) STRICT;
  `));
  const listBalances = db.prepare('SELECT section, uses FROM medical_balances WHERE character_id = ?');
  const getGrant = db.prepare('SELECT character_id, section, uses FROM medical_grants WHERE receipt_id = ?');
  const saveGrant = db.prepare('INSERT INTO medical_grants (receipt_id, character_id, section, uses) VALUES (?, ?, ?, ?)');
  const getAid = db.prepare('SELECT donor_id, patient_id, section FROM medical_aid_receipts WHERE token = ?');
  const saveAid = db.prepare('INSERT INTO medical_aid_receipts (token, donor_id, patient_id, section) VALUES (?, ?, ?, ?)');
  const increase = db.prepare(`
    INSERT INTO medical_balances (character_id, section, uses) VALUES (?, ?, ?)
    ON CONFLICT (character_id, section) DO UPDATE SET uses = medical_balances.uses + excluded.uses
    WHERE medical_balances.uses <= ?
  `);
  const debit = db.prepare(`
    UPDATE medical_balances SET uses = uses - 1 WHERE character_id = ? AND section = ? AND uses > 0
  `);
  const reduce = db.prepare('UPDATE medical_balances SET uses = ? WHERE character_id = ? AND section = ? AND uses > ?');
  const revive = db.prepare(`
    UPDATE character_vitals SET hp = ?, recover_at = NULL
    WHERE character_id = ? AND recover_at IS NOT NULL
    RETURNING hp, recover_at AS recoverAt
  `);

  function requireCharacter(id) {
    if (!findCharacter.get(id)) fail('UNKNOWN_CHARACTER');
  }

  function balances(characterId) {
    const totals = { medkit: 0, medkit_army: 0, medkit_scientic: 0 };
    for (const { section, uses } of listBalances.all(characterId)) totals[section] = uses;
    return totals;
  }

  function get(characterId) {
    checkCharacterId(characterId);
    requireCharacter(characterId);
    return balances(characterId);
  }

  // Read absolute native totals after applying any confirmed aid for the same
  // frame. That aid is already reflected in the durable balance.
  function observeDecrease(characterId, balancesBySection) {
    if (!validCharacterId(characterId)) return false;
    const observed = observedBalances(balancesBySection);
    if (!observed || !findCharacter.get(characterId)) return false;

    const before = balances(characterId);
    const increases = (current) => sections.some((section) => observed[section] > current[section]);
    if (increases(before)) return false;
    if (sections.every((section) => observed[section] === before[section])) return observed;

    return transaction(db, () => {
      if (!findCharacter.get(characterId)) return false;
      const current = balances(characterId);
      if (increases(current)) return false;
      for (const section of sections) {
        const uses = observed[section];
        if (uses < current[section] && reduce.run(uses, characterId, section, uses).changes !== 1)
          fail('MEDICAL_BALANCE_CHANGED');
      }
      return observed;
    });
  }

  // The caller authenticates the host grant or supplies an explicit harness
  // fixture. Native counts and client messages never call this entry point.
  function grant(characterId, section, uses, receiptId) {
    checkCharacterId(characterId);
    checkSection(section);
    checkKey(receiptId);
    if (!Number.isSafeInteger(uses) || uses < 1 || uses > MAX_USES_PER_KIT)
      throw new RangeError('Invalid number of medkit uses');

    return transaction(db, () => {
      const receipt = getGrant.get(receiptId);
      if (receipt) {
        if (receipt.character_id !== characterId || receipt.section !== section || receipt.uses !== uses)
          fail('GRANT_CONFLICT');
        return { ...balances(characterId), replayed: true };
      }
      requireCharacter(characterId);
      if (increase.run(characterId, section, uses, MAX_BALANCE - uses).changes !== 1) fail('MEDICAL_BALANCE_LIMIT');
      saveGrant.run(receiptId, characterId, section, uses);
      return { ...balances(characterId), replayed: false };
    });
  }

  // The scene authenticates the live offer and checks reach. Persisted downed
  // state, dose availability and the globally unique offer receipt are checked here.
  function aid(donorId, patientId, section, token) {
    checkCharacterId(donorId);
    checkCharacterId(patientId);
    checkSection(section);
    checkKey(token);
    if (donorId === patientId) throw new RangeError('Aid requires a different patient');

    return transaction(db, () => {
      const receipt = getAid.get(token);
      if (receipt) {
        if (receipt.donor_id !== donorId || receipt.patient_id !== patientId || receipt.section !== section)
          fail('AID_CONFLICT');
        const patient = readVitals.get(patientId);
        if (!patient) fail('MISSING_PATIENT_VITALS');
        return { ...patient, replayed: true };
      }
      requireCharacter(donorId);
      requireCharacter(patientId);
      if (readVitals.get(donorId)?.recoverAt != null) fail('DONOR_DOWNED');

      const patient = revive.get(RESCUE_HEALTH, patientId);
      if (!patient) fail('PATIENT_NOT_DOWNED');
      if (debit.run(donorId, section).changes !== 1) fail('NO_MEDICAL_USES');
      saveAid.run(token, donorId, patientId, section);
      return { ...patient, replayed: false };
    });
  }

  return { get, grant, aid, observeDecrease };
}
