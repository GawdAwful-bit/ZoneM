import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openGround } from '../src/ground.mjs';

const drop = {
  id: 'a'.repeat(32), owner: 'alpha', level: 'l01_escape', source: 'native_42',
  x: -220.75, y: -19.9, z: -168.25, count: 16,
};
const next = { ...drop, id: '0'.repeat(32), owner: 'bravo', level: 'l02_garbage', count: 1 };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-ground-'));
  const path = join(directory, 'world.sqlite');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE credits (id TEXT PRIMARY KEY, count INTEGER NOT NULL)');
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { path, db, ground: openGround(db) };
}

const creditRows = (db) =>
  db.prepare('SELECT id, count FROM credits ORDER BY id').all().map((row) => ({ ...row }));

test('ground drops persist in placement order and a live duplicate does not replace a drop', (t) => {
  const { path, db, ground } = fixture(t);
  assert.deepEqual(ground.list(), []);
  ground.place(drop);
  ground.place(next);
  assert.throws(() => ground.place({ ...drop, count: 1 }), /UNIQUE constraint failed/);
  db.close();

  const reopened = new DatabaseSync(path);
  try {
    const restored = openGround(reopened);
    assert.deepEqual(restored.list(), [drop, next]);
    assert.deepEqual(restored.take(drop.id, (row) => {
      assert.deepEqual(row, drop);
      reopened.prepare('INSERT INTO credits VALUES (?, ?)').run(row.id, row.count);
    }), drop);
    assert.equal(restored.take(drop.id, () => assert.fail('Credited a removed drop')), undefined);
    assert.equal(restored.take('f'.repeat(32), () => assert.fail('Credited a missing drop')), undefined);
    assert.deepEqual(restored.list(), [next]);
  } finally {
    reopened.close();
  }
  const final = new DatabaseSync(path);
  try {
    assert.deepEqual(openGround(final).list(), [next]);
    assert.deepEqual(creditRows(final), [{ id: drop.id, count: drop.count }]);
  } finally {
    final.close();
  }
});

test('credit failure rolls back the drop and credit without disturbing an outer transaction', (t) => {
  const { path, db, ground } = fixture(t);
  const other = new DatabaseSync(path);
  try {
    const observer = openGround(other);
    const credit = db.prepare('INSERT INTO credits VALUES (?, ?)');
    ground.place(drop);
    db.exec('BEGIN IMMEDIATE');
    credit.run('earlier', 3);
    const error = Error('credit rejected');
    assert.throws(() => ground.take(drop.id, (row) => {
      assert.equal(db.isTransaction, true);
      assert.deepEqual(observer.list(), [drop]);
      credit.run(row.id, row.count);
      throw error;
    }), (received) => received === error);
    assert.deepEqual(ground.list(), [drop]);
    assert.deepEqual(creditRows(db), [{ id: 'earlier', count: 3 }]);

    assert.deepEqual(ground.take(drop.id, (row) => credit.run(row.id, row.count)), drop);
    assert.deepEqual(ground.list(), []);
    assert.deepEqual(observer.list(), [drop]);
    db.exec('ROLLBACK');
    assert.deepEqual(observer.list(), [drop]);
    assert.deepEqual(creditRows(other), []);

    assert.deepEqual(ground.take(drop.id, (row) => credit.run(row.id, row.count)), drop);
    assert.deepEqual(observer.list(), []);
    assert.deepEqual(creditRows(other), [{ id: drop.id, count: drop.count }]);
  } finally {
    other.close();
  }
});

test('ground rejects invalid rows and asynchronous credit callbacks', (t) => {
  const { ground, db } = fixture(t);
  for (const change of [
    { id: 'A'.repeat(32) }, { id: 'a'.repeat(31) }, { owner: 'alpha\n' }, { level: '../other' },
    { source: '' }, { x: Infinity }, { y: 100001 }, { z: '1' }, { count: 0 }, { count: 17 }, { count: 1.5 },
  ]) assert.throws(() => ground.place({ ...drop, ...change }), /Invalid ground drop/);
  assert.deepEqual(ground.list(), []);

  ground.place(drop);
  assert.throws(() => ground.take(drop.id, async () => assert.fail('Invoked an async callback')), /synchronous/);
  assert.throws(() => ground.take(drop.id, (row) => {
    db.prepare('INSERT INTO credits VALUES (?, ?)').run(row.id, row.count);
    return Promise.resolve();
  }), /synchronous/);
  assert.deepEqual(ground.list(), [drop]);
  assert.deepEqual(creditRows(db), []);
});

test('simultaneous takes on separate connections credit a drop once', { timeout: 10000 }, async (t) => {
  const { path, db, ground } = fixture(t);
  ground.place(drop);
  const moduleUrl = new URL('../src/ground.mjs', import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const contenders = Array.from({ length: 2 }, () => new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    async function contest() {
      const { path, moduleUrl, gate, id } = workerData;
      const { openGround } = await import(moduleUrl);
      const db = new DatabaseSync(path, { timeout: 5000 });
      try {
        const ground = openGround(db);
        if (Atomics.add(gate, 0, 1) === 0) {
          if (Atomics.wait(gate, 0, 1, 5000) === 'timed-out') throw Error('Second contender did not arrive');
        } else {
          Atomics.notify(gate, 0);
        }
        let credits = 0;
        const claimed = ground.take(id, (row) => {
          credits++;
          db.prepare('INSERT INTO credits VALUES (?, ?)').run(row.id, row.count);
        });
        parentPort.postMessage({ claimed, credits });
      } finally {
        db.close();
      }
    }
    contest().catch((error) => { throw error; });
  `, { eval: true, workerData: { path, moduleUrl, gate, id: drop.id } }));

  const settled = await Promise.allSettled(contenders.map((worker) => new Promise((resolve, reject) => {
    let result;
    worker.once('message', (message) => { result = message; });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code === 0 && result) resolve(result);
      else reject(Error(`Ground claim worker exited with code ${code}`));
    });
  })));
  const results = settled.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  }).sort((a, b) => b.credits - a.credits);
  assert.deepEqual(results, [{ claimed: drop, credits: 1 }, { claimed: undefined, credits: 0 }]);
  assert.deepEqual(ground.list(), []);
  assert.deepEqual(creditRows(db), [{ id: drop.id, count: drop.count }]);
});
