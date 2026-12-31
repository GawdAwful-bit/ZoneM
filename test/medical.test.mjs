import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { openMedical } from '../src/medical.mjs';
import { openWorld } from '../src/persistence.mjs';

const zero = { medkit: 0, medkit_army: 0, medkit_scientic: 0 };
const downed = { hp: 0.05, recoverAt: 1000 };
const revived = { hp: 1, recoverAt: null };
const spawn = { level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };

function fixture(path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 5000 });
  const world = openWorld(db);
  const medical = openMedical(db);
  function character(player) {
    const characterId = world.character(player).id;
    world.checkpoint([{ characterId, pose: { id: player, ...spawn } }]);
    return characterId;
  }
  function down(id, recoverAt = downed.recoverAt) {
    world.saveVitals(id, downed.hp, recoverAt);
  }
  return { db, world, medical, character, down };
}

function memory(t) {
  const result = fixture();
  t.after(() => result.db.close());
  return result;
}

function tempPath(t) {
  const folder = mkdtempSync(join(tmpdir(), 'zonem-medical-'));
  const path = join(folder, 'world.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true });
    rmdirSync(folder);
  });
  return path;
}

test('all characters start at zero, and valid trusted receipts credit only their named kit', (t) => {
  const { db, medical, character } = memory(t);
  const actor = character('scout');
  const other = character('guide');
  const sample = medical.get(actor);
  assert.deepEqual(sample, zero);
  sample.medkit = 100;
  assert.deepEqual(medical.get(actor), zero);
  assert.equal(db.prepare('SELECT count(*) AS n FROM medical_balances').get().n, 0);

  assert.deepEqual(medical.grant(actor, 'medkit', 2, 'fixture-kit'), { ...zero, medkit: 2, replayed: false });
  medical.grant(actor, 'medkit_army', 1, 'army-loot');
  medical.grant(actor, 'medkit_scientic', 2, 'scientific-loot');
  const totals = { medkit: 2, medkit_army: 1, medkit_scientic: 2 };
  assert.deepEqual(medical.get(actor), totals);
  assert.deepEqual(medical.grant(actor, 'medkit', 2, 'fixture-kit'), { ...totals, replayed: true });
  assert.throws(() => medical.grant(other, 'medkit', 2, 'fixture-kit'), { code: 'GRANT_CONFLICT' });
  assert.throws(() => medical.grant(actor, 'medkit_army', 2, 'fixture-kit'), { code: 'GRANT_CONFLICT' });
  assert.throws(() => medical.grant(actor, 'medkit', 1, 'fixture-kit'), { code: 'GRANT_CONFLICT' });
  assert.deepEqual(medical.get(other), zero);
});

test('aid spends exactly one named dose, clears persisted downed state, and does not apply twice', (t) => {
  const { world, medical, character, down } = memory(t);
  const donor = character('scout'), patient = character('guide'), other = character('rival');
  medical.grant(donor, 'medkit', 2, 'first-kit');
  medical.grant(donor, 'medkit_army', 2, 'backup-kit');
  down(patient);

  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer-one'), { ...revived, replayed: false });
  assert.deepEqual(world.vitals(patient), revived);
  assert.deepEqual(medical.get(donor), { ...zero, medkit: 1, medkit_army: 2 });
  assert.deepEqual(medical.get(patient), zero);
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer-one'), { ...revived, replayed: true });
  assert.throws(() => medical.aid(donor, patient, 'medkit', 'different-offer'), { code: 'PATIENT_NOT_DOWNED' });
  assert.throws(() => medical.aid(donor, patient, 'medkit_army', 'offer-one'), { code: 'AID_CONFLICT' });
  assert.throws(() => medical.aid(donor, other, 'medkit', 'offer-one'), { code: 'AID_CONFLICT' });
  assert.throws(() => medical.aid(other, patient, 'medkit', 'offer-one'), { code: 'AID_CONFLICT' });

  // A historical offer must not revive a patient in a later downed episode.
  down(patient, 3000);
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer-one'), { hp: 0.05, recoverAt: 3000, replayed: true });
  assert.deepEqual(world.vitals(patient), { hp: 0.05, recoverAt: 3000 });
  assert.deepEqual(medical.grant(donor, 'medkit', 2, 'first-kit'),
    { ...zero, medkit: 1, medkit_army: 2, replayed: true });
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer-two'), { ...revived, replayed: false });
  assert.equal(medical.get(donor).medkit, 0);
});

test('missing doses, a downed donor, or a patient without a downed marker leave durable state intact', (t) => {
  const { db, world, medical, character, down } = memory(t);
  const donor = character('scout'), patient = character('guide');
  assert.throws(() => medical.aid(donor, patient, 'medkit', 'no-vitals'), { code: 'PATIENT_NOT_DOWNED' });
  world.saveVitals(patient, 0.05);
  assert.throws(() => medical.aid(donor, patient, 'medkit', 'low-health'), { code: 'PATIENT_NOT_DOWNED' });

  down(patient);
  medical.grant(donor, 'medkit_scientic', 2, 'only-sci-kit');
  assert.throws(() => medical.aid(donor, patient, 'medkit_army', 'wrong-kit'), { code: 'NO_MEDICAL_USES' });
  assert.deepEqual(world.vitals(patient), downed);
  assert.equal(medical.get(donor).medkit_scientic, 2);
  down(donor);
  assert.throws(() => medical.aid(donor, patient, 'medkit_scientic', 'downed-donor'), { code: 'DONOR_DOWNED' });
  assert.deepEqual(world.vitals(patient), downed);
  assert.equal(db.prepare('SELECT count(*) AS n FROM medical_aid_receipts').get().n, 0);
});

test('invalid inputs and unknown characters cannot create balances or claim an offer', (t) => {
  const { medical, character } = memory(t);
  const donor = character('scout'), patient = character('guide');
  assert.throws(() => medical.get('scout'), RangeError);
  assert.throws(() => medical.get(randomUUID()), { code: 'UNKNOWN_CHARACTER' });
  assert.throws(() => medical.grant(randomUUID(), 'medkit', 2, 'unknown'), { code: 'UNKNOWN_CHARACTER' });
  for (const uses of [0, -1, 3, 1.5, Infinity, '2']) {
    assert.throws(() => medical.grant(donor, 'medkit', uses, 'invalid-count'), RangeError);
  }
  for (const section of ['medkit_scientific', 'bandage', '', null]) {
    assert.throws(() => medical.grant(donor, section, 1, 'invalid-section'), RangeError);
    assert.throws(() => medical.aid(donor, patient, section, 'invalid-section'), RangeError);
  }
  for (const key of ['', 'space here', 'bad/offer', 'a'.repeat(65), 1]) {
    assert.throws(() => medical.grant(donor, 'medkit', 1, key), RangeError);
    assert.throws(() => medical.aid(donor, patient, 'medkit', key), RangeError);
  }
  assert.throws(() => medical.aid(donor, donor, 'medkit', 'same'), RangeError);
  assert.throws(() => medical.aid(donor, randomUUID(), 'medkit', 'unknown-patient'), { code: 'UNKNOWN_CHARACTER' });
  assert.deepEqual(medical.get(donor), zero);
});

test('self-use observations persist exact per-kit decreases and unchanged samples do not spend twice', (t) => {
  const { db, world, medical, character } = memory(t);
  const actor = character('scout');
  assert.deepEqual(medical.observeDecrease(actor, zero), zero);
  assert.equal(db.prepare('SELECT count(*) AS n FROM medical_balances').get().n, 0);
  world.saveVitals(actor, 0.6);
  medical.grant(actor, 'medkit', 2, 'self-kit');
  medical.grant(actor, 'medkit_army', 1, 'self-army-kit');
  medical.grant(actor, 'medkit_scientic', 2, 'self-scientific-kit');
  const sample = { medkit: 1, medkit_army: 0, medkit_scientic: 0 };
  assert.deepEqual(medical.observeDecrease(actor, sample), sample);
  assert.deepEqual(medical.observeDecrease(actor, sample), sample);
  assert.deepEqual(openMedical(db).get(actor), sample);
  assert.deepEqual(medical.grant(actor, 'medkit', 2, 'self-kit'), { ...sample, replayed: true });
  assert.deepEqual(world.vitals(actor), { hp: 0.6, recoverAt: null });
  assert.equal(db.prepare('SELECT count(*) AS n FROM medical_aid_receipts').get().n, 0);
});

test('malformed, incomplete, unknown and increasing observations return false without partial writes', (t) => {
  const { medical, character } = memory(t);
  const actor = character('scout');
  medical.grant(actor, 'medkit', 2, 'first-kit');
  medical.grant(actor, 'medkit_army', 1, 'army-kit');
  const initial = { ...zero, medkit: 2, medkit_army: 1 };
  const accessor = { ...zero, get medkit() { throw new Error('must not read accessors'); } };
  const proxy = Proxy.revocable({}, {});
  proxy.revoke();
  for (const sample of [
    null, undefined, [], 1, '0,0,0', {}, { medkit: 1, medkit_army: 0 },
    { ...zero, bandage: 0 }, { ...zero, [Symbol('hidden extra')]: 0 },
    Object.create(zero), { ...zero, medkit: '1' }, { ...zero, medkit: -1 },
    { ...zero, medkit: 0.5 }, { ...zero, medkit: NaN }, { ...zero, medkit: Infinity },
    { ...zero, medkit: Number.MAX_SAFE_INTEGER + 1 }, accessor, proxy.proxy,
    { ...zero, medkit: 1, medkit_army: 2 }, // One higher count rejects the entire sample.
  ]) assert.equal(medical.observeDecrease(actor, sample), false);
  assert.equal(medical.observeDecrease(randomUUID(), zero), false);
  assert.equal(medical.observeDecrease('scout', zero), false);
  assert.deepEqual(medical.get(actor), initial);
  const exact = Object.assign(Object.create(null), { ...zero, medkit: 1, medkit_army: 1 });
  assert.deepEqual(medical.observeDecrease(actor, exact), { ...exact });
});

test('a post-treatment snapshot only charges additional self-use, including within the same kit section', (t) => {
  const { medical, world, character, down } = memory(t);
  const donor = character('scout'), patient = character('guide');
  medical.grant(donor, 'medkit', 2, 'first-kit');
  medical.grant(donor, 'medkit_army', 2, 'second-kit');

  down(patient);
  medical.aid(donor, patient, 'medkit', 'offer-one');
  const afterAid = { ...zero, medkit: 1, medkit_army: 2 };
  assert.equal(medical.observeDecrease(donor, { ...afterAid, medkit: 2 }), false);
  assert.deepEqual(medical.observeDecrease(donor, afterAid), afterAid);
  assert.deepEqual(medical.get(donor), afterAid);

  medical.grant(donor, 'medkit', 2, 'new-kit');
  down(patient);
  medical.aid(donor, patient, 'medkit', 'offer-two');
  // Native treatment and self-use from the same section plus another kit use
  // can be reported together. The confirmed treatment has already spent one.
  const afterBoth = { ...zero, medkit: 1, medkit_army: 1 };
  assert.deepEqual(medical.observeDecrease(donor, afterBoth), afterBoth);
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer-two'), { ...revived, replayed: true });
  assert.deepEqual(medical.get(donor), afterBoth);
  assert.deepEqual(world.vitals(patient), revived);
});

test('observation writes join the enclosing transaction and roll back on a later section failure', (t) => {
  const { db, medical, character } = memory(t);
  const actor = character('scout');
  medical.grant(actor, 'medkit', 2, 'kit');
  medical.grant(actor, 'medkit_army', 1, 'army-kit');
  const initial = { ...zero, medkit: 2, medkit_army: 1 };
  db.exec(`CREATE TRIGGER reject_observed_uses BEFORE UPDATE ON medical_balances
    WHEN NEW.section = 'medkit_army' BEGIN SELECT RAISE(ABORT, 'observation write failed'); END;`);
  assert.throws(() => medical.observeDecrease(actor, zero), /observation write failed/);
  assert.deepEqual(medical.get(actor), initial);
  db.exec('DROP TRIGGER reject_observed_uses');
  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(medical.observeDecrease(actor, zero), zero);
  assert.deepEqual(medical.get(actor), zero);
  db.exec('ROLLBACK');
  assert.deepEqual(medical.get(actor), initial);
});

test('a failed receipt write and an enclosing rollback undo both revive and dose debit', (t) => {
  const { db, world, medical, character, down } = memory(t);
  const donor = character('scout'), patient = character('guide');
  db.exec(`CREATE TRIGGER reject_grant BEFORE INSERT ON medical_grants
    WHEN NEW.receipt_id = 'first-kit' BEGIN SELECT RAISE(ABORT, 'grant receipt failed'); END;`);
  assert.throws(() => medical.grant(donor, 'medkit', 1, 'first-kit'), /grant receipt failed/);
  assert.deepEqual(medical.get(donor), zero);
  db.exec('DROP TRIGGER reject_grant');
  medical.grant(donor, 'medkit', 1, 'first-kit');
  down(patient);

  db.exec(`CREATE TRIGGER reject_aid BEFORE INSERT ON medical_aid_receipts
    WHEN NEW.token = 'offer' BEGIN SELECT RAISE(ABORT, 'aid receipt failed'); END;`);
  assert.throws(() => medical.aid(donor, patient, 'medkit', 'offer'), /aid receipt failed/);
  assert.deepEqual(world.vitals(patient), downed);
  assert.equal(medical.get(donor).medkit, 1);
  db.exec('DROP TRIGGER reject_aid');

  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer'), { ...revived, replayed: false });
  assert.equal(medical.get(donor).medkit, 0);
  db.exec('ROLLBACK');
  assert.deepEqual(world.vitals(patient), downed);
  assert.equal(medical.get(donor).medkit, 1);
  assert.deepEqual(medical.aid(donor, patient, 'medkit', 'offer'), { ...revived, replayed: false });
});

test('reopening preserves dose grants and successful offers without refilling a spent dose', (t) => {
  const path = tempPath(t);
  const first = fixture(path);
  let donor, patient;
  try {
    donor = first.character('scout');
    patient = first.character('guide');
    first.medical.grant(donor, 'medkit_army', 2, 'kit');
    first.down(patient);
    first.medical.aid(donor, patient, 'medkit_army', 'offer');
  } finally {
    first.db.close();
  }

  const reopened = fixture(path);
  try {
    assert.deepEqual(reopened.medical.grant(donor, 'medkit_army', 2, 'kit'),
      { ...zero, medkit_army: 1, replayed: true });
    assert.deepEqual(reopened.medical.aid(donor, patient, 'medkit_army', 'offer'), { ...revived, replayed: true });
    assert.deepEqual(reopened.world.vitals(patient), revived);
    assert.deepEqual(reopened.medical.get(donor), { ...zero, medkit_army: 1 });
  } finally {
    reopened.db.close();
  }
});

test('two connections racing to rescue one patient debit only the winning donor', async (t) => {
  const path = tempPath(t);
  const initial = fixture(path);
  let first, second, patient;
  try {
    first = initial.character('scout');
    second = initial.character('guide');
    patient = initial.character('patient');
    initial.medical.grant(first, 'medkit', 1, 'scout-kit');
    initial.medical.grant(second, 'medkit', 1, 'guide-kit');
    initial.down(patient);
  } finally {
    initial.db.close();
  }

  const url = new URL('../src/medical.mjs', import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  function contender(donor, token) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(`
        const { parentPort, workerData } = require('node:worker_threads');
        const { DatabaseSync } = require('node:sqlite');
        import(workerData.url).then(({ openMedical }) => {
          const { path, gate, donor, patient, token } = workerData;
          const db = new DatabaseSync(path, { timeout: 5000 });
          try {
            const medical = openMedical(db);
            parentPort.postMessage('ready');
            if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('Missing contender');
            try {
              parentPort.postMessage({ donor, result: medical.aid(donor, patient, 'medkit', token) });
            } catch (error) {
              parentPort.postMessage({ donor, code: error.code });
            }
          } finally {
            db.close();
          }
        });
      `, { eval: true, workerData: { url, path, gate, donor, patient, token } });
      let result;
      worker.on('message', (message) => {
        if (message !== 'ready') result = message;
        else if (++ready === 2) {
          Atomics.store(gate, 0, 1);
          Atomics.notify(gate, 0);
        }
      });
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code === 0 && result) resolve(result);
        else reject(new Error(`Medical contender exited with code ${code}`));
      });
    });
  }
  const settled = await Promise.allSettled([contender(first, 'first'), contender(second, 'second')]);
  const outcomes = settled.map((entry) => {
    if (entry.status === 'rejected') throw entry.reason;
    return entry.value;
  });
  assert.deepEqual(outcomes.map(({ code }) => code ?? 'OK').sort(), ['OK', 'PATIENT_NOT_DOWNED']);
  const after = fixture(path);
  try {
    const winner = outcomes.find(({ result }) => result).donor;
    const loser = outcomes.find(({ code }) => code).donor;
    assert.equal(after.medical.get(winner).medkit, 0);
    assert.equal(after.medical.get(loser).medkit, 1);
    assert.deepEqual(after.world.vitals(patient), revived);
    assert.equal(after.db.prepare('SELECT count(*) AS n FROM medical_aid_receipts').get().n, 1);
  } finally {
    after.db.close();
  }
});
