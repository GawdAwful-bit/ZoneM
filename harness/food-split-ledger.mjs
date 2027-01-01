import assert from 'node:assert/strict';

const actions = ['seed', 'split', 'restore-split', 'combine', 'restore-combined'];
const epochPattern = /^\d{29}$/;
const hexPattern = /^[a-f0-9]{32}$/;
const namePattern = /^[A-Za-z0-9_.-]{1,96}$/;
const nativeId = id => Number.isInteger(id) && id >= 0 && id <= 65534;
const serialNumber = id => Number.isInteger(id) && id >= 1 && id <= 9999;
const sameItem = (a, b) => a.id === b.id && a.name === b.name;

function checkedEvidence(value) {
  const { epoch, lease, serial, owner, total, items, absent } = value ?? {};
  assert.ok(epochPattern.test(epoch ?? '') && hexPattern.test(lease ?? '') && serialNumber(serial) &&
    nativeId(owner) && Array.isArray(items) && items.length <= 2 &&
    (absent === null || (nativeId(absent) && absent !== owner)),
  'Invalid native MRE scope');
  let previous = -1, sum = 0;
  for (const item of items) {
    assert.ok(nativeId(item?.id) && item.id > previous && item.id !== owner && item.id !== absent &&
      namePattern.test(item.name ?? '') && Number.isInteger(item.uses) && item.uses >= 1 && item.uses <= 3 &&
      item.onlineOwner === owner && item.alifeOwner === owner, 'Invalid native MRE ownership or portion count');
    previous = item.id;
    sum += item.uses;
  }
  assert.equal(total, sum, 'Native MRE total disagrees with the objects');
  return { epoch, lease, serial, owner, total, items, absent };
}

export function parseFoodSplitEvidence(text, scope) {
  if (typeof text !== 'string' || text.length > 512 || !text.endsWith('\nEND\n')) return;
  const [header, ...rows] = text.slice(0, -5).split('\n');
  const { epoch, lease, serial } = scope;
  if (header !== `FOODSPLIT1 ${epoch} ${lease} ${serial}`) return;
  const denial = rows.length === 1 && /^DENIED ([a-z_]{1,32})$/.exec(rows[0]);
  if (denial) throw Error(`Native MRE probe refused ${denial[1]}`);
  const [bag, ...entries] = rows;
  const match = /^BAG (\d{1,5}) ([0-2]) ([0-6])$/.exec(bag ?? '');
  const absent = /^ABSENT (-|\d{1,5})$/.exec(entries.pop() ?? '');
  assert.ok(match && entries.length === +match[2] && absent, 'Malformed native MRE rows');
  const items = entries.map(entry => {
    const row = /^MRE (\d{1,5}) ([A-Za-z0-9_.-]{1,96}) ([1-3]) (\d{1,5}) (\d{1,5})$/.exec(entry);
    assert.ok(row, 'Malformed native MRE item');
    return { id: +row[1], name: row[2], uses: +row[3], onlineOwner: +row[4], alifeOwner: +row[5] };
  });
  return checkedEvidence({ epoch, lease, serial, owner: +match[1], total: +match[3], items,
    absent: absent[1] === '-' ? null : +absent[1] });
}

function roster(a, b) {
  return a.owner === b.owner && a.total === b.total && a.absent === b.absent &&
    a.items.length === b.items.length && a.items.every((item, i) => sameItem(item, b.items[i]) && item.uses === b.items[i].uses);
}

export function verifyFoodSplitTransition(action, before, after) {
  before = checkedEvidence(before);
  after = checkedEvidence(after);
  assert.equal(after.owner, before.owner, 'Native actor identity changed');
  assert.equal(after.total, 3, 'MRE transformation did not conserve three uses');
  if (action === 'restore-split' || action === 'restore-combined') {
    assert.ok(before.epoch !== after.epoch && before.lease !== after.lease && roster(before, after),
      'Cold restore changed the native inventory or reused a boot');
    return;
  }
  assert.ok(before.epoch === after.epoch && before.lease === after.lease && after.serial > before.serial,
    'MRE transformation crossed native boots or used stale evidence');
  if (action === 'seed') {
    assert.ok(before.total === 0 && before.absent === null && after.items.length === 1 && after.absent === null,
      'The fixture requires an empty baseline and one owned starter MRE');
  } else if (action === 'split') {
    const original = before.items[0];
    const portion = after.items.find(item => item.id === original?.id);
    assert.ok(before.total === 3 && before.items.length === 1 && after.items.length === 2 && after.absent === null &&
      portion && sameItem(original, portion) && portion.uses === 2 && after.items.some(item => item.uses === 1),
    'Stock split did not preserve the original ID and add a distinct one-use item');
  } else if (action === 'combine') {
    const source = before.items.find(item => item.uses === 1);
    const target = before.items.find(item => item.uses === 2);
    assert.ok(before.total === 3 && source && target && after.items.length === 1 &&
      sameItem(target, after.items[0]) && after.absent === source.id,
    'Stock combine did not retain the target and remove the one-use donor from both registries');
  } else throw Error('Unknown MRE transformation');
}

// Private fixture ledger. Each receipt and its resulting owned roster commit together.
export function openFoodSplitLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS food_split_fixture (
    lot TEXT PRIMARY KEY, character_id TEXT NOT NULL REFERENCES characters(character_id),
    stage INTEGER NOT NULL, evidence TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS food_split_evidence (
    lot TEXT NOT NULL REFERENCES food_split_fixture(lot), stage INTEGER NOT NULL,
    action TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
    PRIMARY KEY(lot, stage)
  ) STRICT;`);
  const find = db.prepare('SELECT stage,evidence FROM food_split_fixture WHERE lot=? AND character_id=?');
  const create = db.prepare('INSERT INTO food_split_fixture VALUES (?, ?, 0, ?)');
  const receipt = db.prepare('SELECT before_json,after_json FROM food_split_evidence WHERE lot=? AND stage=?');
  const append = db.prepare('INSERT INTO food_split_evidence VALUES (?, ?, ?, ?, ?)');
  const advance = db.prepare('UPDATE food_split_fixture SET stage=?,evidence=? WHERE lot=? AND character_id=? AND stage=?');

  function ownerState(character, lot) {
    const state = find.get(lot, character);
    assert.ok(state, 'Private MRE lot belongs to another character or is missing');
    return { stage: state.stage, evidence: JSON.parse(state.evidence) };
  }

  return {
    initialize(character, lot, baseline) {
      const value = checkedEvidence(baseline);
      assert.ok(value.total === 0 && value.absent === null, 'Private MRE lot requires an empty inventory');
      create.run(lot, character, JSON.stringify(value));
    },
    state: ownerState,
    expect(character, lot, action) {
      const state = ownerState(character, lot);
      assert.equal(action, actions[state.stage], 'Unexpected private MRE action');
      return state.evidence;
    },
    record(character, lot, action, before, after) {
      const next = actions.indexOf(action) + 1;
      assert.ok(next, 'Unknown private MRE action');
      verifyFoodSplitTransition(action, before, after);
      const previous = JSON.stringify(checkedEvidence(before)), payload = JSON.stringify(checkedEvidence(after));
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = ownerState(character, lot);
        const prior = receipt.get(lot, next);
        if (prior) {
          assert.ok(prior.before_json === previous && prior.after_json === payload, 'Conflicting MRE receipt replay');
        } else {
          assert.equal(current.stage + 1, next, 'Private MRE action is out of order');
          assert.deepEqual(current.evidence, before, 'MRE input does not match verified durable inventory');
          append.run(lot, next, action, previous, payload);
          assert.equal(advance.run(next, payload, lot, character, current.stage).changes, 1);
        }
        db.exec('COMMIT');
        return { stage: next, replayed: Boolean(prior) };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
