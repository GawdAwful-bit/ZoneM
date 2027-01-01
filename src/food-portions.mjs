import { randomBytes } from 'node:crypto';

export const portionFood = Object.freeze({ section: 'mre', maxUses: 3 });

// The authenticated scene supplies character and process scope. Native reports
// are evidence to compare with owned stock and never create stock.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const tokenPattern = /^[a-f0-9]{32}$/;
const offerMs = 30000;
const scoped = value => typeof value === 'string' && uuid.test(value);
const integer = (value,min,max) => Number.isSafeInteger(value) && value >= min && value <= max;

function fail(code) {
  throw Object.assign(Error(code), { code });
}

function exactObject(report, uses) {
  return report?.count === 1 && report.uses === uses &&
    integer(report.nativeId,0,65534) && typeof report.nativeName === 'string' &&
    /^[A-Za-z0-9_.-]{1,96}$/.test(report.nativeName);
}

function sameObject(report, row) {
  return report.nativeId === row.native_id && report.nativeName === row.native_name;
}

function transaction(db, apply) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT food_portion' : 'BEGIN IMMEDIATE');
  try {
    const result = apply();
    db.exec(nested ? 'RELEASE food_portion' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO food_portion; RELEASE food_portion' : 'ROLLBACK');
    throw error;
  }
}

export function openFoodPortions(db) {
  // This opt-in lot goes through one ownership and projection path, separate
  // from the existing one-item inventory unit and medical balances.
  db.exec(
    'CREATE TABLE IF NOT EXISTS food_portion_stock (' +
      'character_id TEXT PRIMARY KEY REFERENCES characters(character_id), ' +
      'id TEXT NOT NULL UNIQUE, issued INTEGER NOT NULL CHECK(issued BETWEEN 1 AND 3), ' +
      'remaining INTEGER NOT NULL CHECK(remaining BETWEEN 0 AND issued), ' +
      'run TEXT, native_id INTEGER, native_name TEXT, ' +
      'CHECK((native_id IS NULL) = (native_name IS NULL))' +
    ') STRICT;' +
    'CREATE TABLE IF NOT EXISTS food_portion_receipts (' +
      'token TEXT PRIMARY KEY, character_id TEXT NOT NULL REFERENCES food_portion_stock(character_id), ' +
      'run TEXT NOT NULL, native_id INTEGER NOT NULL, native_name TEXT NOT NULL, ' +
      'before_uses INTEGER NOT NULL CHECK(before_uses BETWEEN 1 AND 3), ' +
      'confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1))' +
    ') STRICT;' +
    'CREATE UNIQUE INDEX IF NOT EXISTS food_portion_one_pending ' +
      'ON food_portion_receipts(character_id,run) WHERE confirmed=0;'
  );
  const character = db.prepare('SELECT 1 FROM characters WHERE character_id=?');
  const stock = db.prepare('SELECT * FROM food_portion_stock WHERE character_id=?');
  const grantById = db.prepare('SELECT * FROM food_portion_stock WHERE id=?');
  const insert = db.prepare('INSERT INTO food_portion_stock (character_id,id,issued,remaining) VALUES (?,?,?,?)');
  const connect = db.prepare('UPDATE food_portion_stock SET run=?,native_id=?,native_name=? WHERE character_id=?');
  const spend = db.prepare('UPDATE food_portion_stock SET remaining=remaining-1 WHERE character_id=? AND remaining=?');
  const receipt = db.prepare('SELECT * FROM food_portion_receipts WHERE token=?');
  const pending = db.prepare('SELECT 1 FROM food_portion_receipts WHERE character_id=? AND run=? AND confirmed=0');
  const approveUse = db.prepare(
    'INSERT INTO food_portion_receipts (token,character_id,run,native_id,native_name,before_uses) VALUES (?,?,?,?,?,?)'
  );
  const confirmUse = db.prepare('UPDATE food_portion_receipts SET confirmed=1 WHERE token=?');
  const offers = new Map();

  const readReceipt = (row, use, replayed) => ({
    token: use.token, id: row.id, section: portionFood.section, before: use.before_uses, after: use.before_uses-1,
    nativeId: use.native_id, nativeName: use.native_name, confirmed: use.confirmed === 1, replayed,
  });

  function grant(characterId,id,{ section, count, uses } = {}) {
    if (!scoped(characterId) || !scoped(id) || section !== portionFood.section ||
        count !== 1 || !integer(uses,1,portionFood.maxUses)) fail('INVALID_FOOD_GRANT');
    return transaction(db, () => {
      const old = grantById.get(id);
      if (old) {
        if (old.character_id !== characterId || old.issued !== uses) fail('FOOD_GRANT_CONFLICT');
        return { id, section, uses: old.remaining, replayed:true };
      }
      if (!character.get(characterId)) fail('UNKNOWN_CHARACTER');
      if (stock.get(characterId)) fail('FOOD_LOT_EXISTS');
      insert.run(characterId,id,uses,uses);
      return { id, section, uses, replayed:false };
    });
  }

  function session(characterId,run) {
    if (!scoped(characterId) || !scoped(run)) fail('INVALID_FOOD_SCOPE');

    function state() {
      const row = stock.get(characterId);
      if (!row) return null;
      return { id:row.id, section:portionFood.section, uses:row.remaining, bound:row.run === run };
    }

    function bind(report) {
      return transaction(db, () => {
        const row = stock.get(characterId);
        if (!row) fail('FOOD_UNAVAILABLE');
        const exact = row.remaining > 0 ? exactObject(report,row.remaining)
          : report?.count === 0 && report.uses === 0;
        if (!exact || (row.run === run && row.remaining > 0 && !sameObject(report,row))) fail('FOOD_BIND_MISMATCH');
        if (row.run !== run) {
          connect.run(run,row.remaining ? report.nativeId : null,row.remaining ? report.nativeName : null,characterId);
          offers.delete(characterId);
        }
        return state();
      });
    }

    function ready(row, report, active) {
      return active === true && row?.run === run && row.remaining > 0 && exactObject(report,row.remaining)
        && sameObject(report,row) && !pending.get(characterId,run);
    }

    function offer(report, active) {
      const row = stock.get(characterId);
      if (!ready(row,report,active)) {
        offers.delete(characterId);
        return null;
      }
      let current = offers.get(characterId);
      const now = performance.now();
      if (current?.run !== run || current.before !== row.remaining || now >= current.expires) {
        current = {run,before:row.remaining,expires:now+offerMs,token:randomBytes(16).toString('hex')};
        offers.set(characterId,current);
      }
      return { id:row.id, section:portionFood.section, token:current.token, before:row.remaining,
        nativeId:row.native_id, nativeName:row.native_name };
    }

    function approve(token, report, active) {
      if (typeof token !== 'string' || !tokenPattern.test(token) || active !== true) fail('FOOD_APPROVAL_DENIED');
      return transaction(db, () => {
        const row = stock.get(characterId);
        const old = receipt.get(token);
        if (old) {
          if (row?.run !== run || old.character_id !== characterId || old.run !== run) fail('FOOD_APPROVAL_DENIED');
          return readReceipt(row,old,true);
        }
        const current = offers.get(characterId);
        if (!ready(row,report,active) || current?.token !== token || current.run !== run ||
            current.before !== row.remaining || performance.now() >= current.expires) fail('FOOD_APPROVAL_DENIED');
        if (spend.run(characterId,row.remaining).changes !== 1) fail('FOOD_APPROVAL_DENIED');
        approveUse.run(token,characterId,run,row.native_id,row.native_name,row.remaining);
        offers.delete(characterId);
        return readReceipt(row,receipt.get(token),false);
      });
    }

    function confirm(token, evidence) {
      if (typeof token !== 'string' || !tokenPattern.test(token)) fail('FOOD_EVIDENCE_MISMATCH');
      return transaction(db, () => {
        const row = stock.get(characterId), use = receipt.get(token);
        if (!use || row?.run !== run || use.character_id !== characterId || use.run !== run ||
            evidence?.callbacks !== 1 || evidence.before !== use.before_uses || !sameObject(evidence,use)) {
          fail('FOOD_EVIDENCE_MISMATCH');
        }
        const after = use.before_uses-1;
        if (!(after ? exactObject(evidence,after) : evidence.count === 0 && evidence.uses === 0 &&
            evidence.onlineAbsent === true && evidence.alifeAbsent === true)) fail('FOOD_EVIDENCE_MISMATCH');
        if (use.confirmed) return readReceipt(row,use,true);
        confirmUse.run(token);
        return readReceipt(row,{...use,confirmed:1},false);
      });
    }

    return { state, bind, offer, approve, confirm };
  }

  return { grant, session };
}
