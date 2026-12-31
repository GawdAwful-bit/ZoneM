import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { openLoadouts } from '../src/loadout.mjs';
import { openWorld } from '../src/persistence.mjs';

const initial = { loaded: 8, reserve: 32, condition: 1 };
const spawn = { level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0 };

function fixture(path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 5000 });
  const world = openWorld(db);
  const loadouts = openLoadouts(db);
  function character(player) {
    const characterId = world.character(player).id;
    world.checkpoint([{ characterId, pose: { id: player, ...spawn } }]);
    return characterId;
  }
  return { db, loadouts, character };
}

function memory(t) {
  const result = fixture();
  t.after(() => result.db.close());
  return result;
}

function tempPath(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-loadout-'));
  const path = join(root, 'world.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true });
    rmdirSync(root);
  });
  return path;
}

test('only checkpointed characters initialize once with the observed stock PM loadout', (t) => {
  const { db, loadouts, character } = memory(t);
  const actor = character('scout');
  const other = character('guide');
  assert.throws(() => loadouts.get(randomUUID()), { code: 'UNKNOWN_CHARACTER' });
  assert.throws(() => loadouts.get('scout'), RangeError);
  assert.deepEqual(loadouts.get(actor), initial);

  const empty = { loaded: 0, reserve: 0, condition: 0 };
  assert.deepEqual(loadouts.observe(actor, empty), empty);
  assert.deepEqual(loadouts.get(actor), empty);
  assert.deepEqual(openLoadouts(db).get(actor), empty);
  assert.deepEqual(loadouts.get(other), initial);
});

test('observations allow discrete consumption, reloads and unloads without increasing total or condition', (t) => {
  const { loadouts, character } = memory(t);
  const actor = character('scout');
  for (const state of [
    { loaded: 5, reserve: 32, condition: 0.99 },
    { loaded: 8, reserve: 29, condition: 0.99 },
    { loaded: 2, reserve: 35, condition: 0.99 },
    { loaded: 4, reserve: 30, condition: 0.93 },
  ]) {
    assert.deepEqual(loadouts.observe(actor, state), state);
    assert.deepEqual(loadouts.get(actor), state);
  }
  const approved = { loaded: 4, reserve: 30, condition: 0.93 };
  for (const illegal of [
    { loaded: 5, reserve: 30, condition: 0.93 },
    { loaded: 3, reserve: 32, condition: 0.93 },
    { loaded: 0, reserve: 0, condition: 0.94 },
    { loaded: 9, reserve: 0, condition: 0.9 },
    { loaded: 1.5, reserve: 0, condition: 0.9 },
    { loaded: -1, reserve: 0, condition: 0.9 },
    { loaded: 0, reserve: -1, condition: 0.9 },
    { loaded: 0, reserve: '1', condition: 0.9 },
    { loaded: 0, reserve: 100001, condition: 0.9 },
    { loaded: 0, reserve: 0, condition: NaN },
    { loaded: 0, reserve: 0, condition: -1 },
    null,
  ]) {
    assert.equal(loadouts.observe(actor, illegal), false);
    assert.deepEqual(loadouts.get(actor), approved);
  }
  assert.deepEqual(loadouts.observe(actor, approved), approved);
});

test('drop pickups and loot credits are source-scoped, globally single-use, and replay current state', (t) => {
  const { loadouts, character } = memory(t);
  const first = character('scout');
  const second = character('guide');
  assert.deepEqual(loadouts.take(first, 'shared-event', 6), { ...initial, reserve: 38, replayed: false });
  assert.deepEqual(loadouts.credit(first, 'shared-event', 32), { ...initial, reserve: 70, replayed: false });
  const spent = { loaded: 2, reserve: 60, condition: 0.85 };
  assert.deepEqual(loadouts.observe(first, spent), spent);
  assert.deepEqual(loadouts.take(first, 'shared-event', 6), { ...spent, replayed: true });
  assert.deepEqual(loadouts.credit(first, 'shared-event', 32), { ...spent, replayed: true });
  assert.throws(() => loadouts.take(first, 'shared-event', 5), { code: 'CREDIT_CONFLICT' });
  assert.throws(() => loadouts.credit(first, 'shared-event', 8), { code: 'CREDIT_CONFLICT' });
  assert.throws(() => loadouts.take(second, 'shared-event', 6), { code: 'CREDIT_CONFLICT' });
  assert.throws(() => loadouts.credit(second, 'shared-event', 32), { code: 'CREDIT_CONFLICT' });
  assert.deepEqual(loadouts.get(second), initial);
  assert.deepEqual(loadouts.get(first), spent);
});

test('rejects invalid credits, and reserve overflow leaves the ID available for a later legal credit', (t) => {
  const { loadouts, character } = memory(t);
  const actor = character('scout');
  for (const [key, count] of [['', 1], ['has spaces', 1], ['a'.repeat(65), 1], ['id', 0], ['id', -1], ['id', 1.5],
    ['id', '1'], ['id', Infinity], ['id', 17]]) {
    assert.throws(() => loadouts.take(actor, key, count), RangeError);
  }
  assert.throws(() => loadouts.credit(actor, 'bad', 100001), RangeError);
  assert.throws(() => loadouts.credit(randomUUID(), 'unknown', 1), { code: 'UNKNOWN_CHARACTER' });
  assert.throws(() => loadouts.credit(actor, 'near-limit', 99969), { code: 'RESERVE_LIMIT' });
  loadouts.observe(actor, { ...initial, reserve: 31 });
  assert.deepEqual(loadouts.credit(actor, 'near-limit', 99969), {
    ...initial, reserve: 100000, replayed: false,
  });
  assert.throws(() => loadouts.take(actor, 'cannot-fit', 1), { code: 'RESERVE_LIMIT' });
});

test('receipt failures and an enclosing rollback undo balance, condition, seeding and receipts', (t) => {
  const { db, loadouts, character } = memory(t);
  const actor = character('scout');
  db.exec(`CREATE TRIGGER refuse_ammo_credit BEFORE INSERT ON pm_loadout_credits
    WHEN NEW.id = 'credit' BEGIN SELECT RAISE(ABORT, 'receipt failure'); END;`);
  assert.throws(() => loadouts.credit(actor, 'credit', 12), /receipt failure/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pm_loadouts').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pm_loadout_credits').get().n, 0);
  db.exec('DROP TRIGGER refuse_ammo_credit');

  db.exec('BEGIN IMMEDIATE');
  assert.deepEqual(loadouts.credit(actor, 'credit', 12), { ...initial, reserve: 44, replayed: false });
  assert.deepEqual(loadouts.observe(actor, { loaded: 3, reserve: 4, condition: 0.6 }),
    { loaded: 3, reserve: 4, condition: 0.6 });
  db.exec('ROLLBACK');
  assert.deepEqual(loadouts.get(actor), initial);
  assert.deepEqual(loadouts.credit(actor, 'credit', 12), { ...initial, reserve: 44, replayed: false });
});

test('reopening preserves the approved loadout and receipt history without re-seeding', (t) => {
  const path = tempPath(t);
  const first = fixture(path);
  const actor = first.character('scout');
  const last = { loaded: 1, reserve: 5, condition: 0.5 };
  try {
    first.loadouts.take(actor, 'drop-1', 10);
    first.loadouts.credit(actor, 'receipt-1', 16);
    assert.deepEqual(first.loadouts.observe(actor, last), last);
  } finally {
    first.db.close();
  }
  const reopened = fixture(path);
  try {
    assert.deepEqual(reopened.loadouts.get(actor), last);
    assert.deepEqual(reopened.loadouts.take(actor, 'drop-1', 10), { ...last, replayed: true });
    assert.deepEqual(reopened.loadouts.credit(actor, 'receipt-1', 16), { ...last, replayed: true });
    assert.equal(reopened.loadouts.observe(actor, initial), false);
  } finally {
    reopened.db.close();
  }
});

test('concurrent connections credit one drop once alongside a distinct credit', async (t) => {
  const path = tempPath(t);
  const first = fixture(path);
  let actor;
  try {
    actor = first.character('scout');
    first.loadouts.get(actor);
  } finally {
    first.db.close();
  }

  const url = new URL('../src/loadout.mjs', import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  const run = (otherId) => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      import(workerData.url).then(({ openLoadouts }) => {
        const { path, gate, actor, otherId } = workerData;
        const db = new DatabaseSync(path, { timeout: 5000 });
        try {
          const loadouts = openLoadouts(db);
          parentPort.postMessage('ready');
          if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw Error('Missing contender');
          const pickup = loadouts.take(actor, 'one-drop', 5);
          const bonus = loadouts.credit(actor, otherId, 2);
          parentPort.postMessage({ pickup, bonus });
        } finally {
          db.close();
        }
      });
    `, { eval: true, workerData: { path, url, gate, actor, otherId } });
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
      else reject(new Error(`Loadout worker exited with code ${code}`));
    });
  });
  const settled = await Promise.allSettled([run('receipt-a'), run('receipt-b')]);
  const results = settled.map((entry) => {
    if (entry.status === 'rejected') throw entry.reason;
    return entry.value;
  });
  assert.equal(results.filter(({ pickup }) => pickup.replayed).length, 1);
  assert.equal(results.filter(({ bonus }) => bonus.replayed).length, 0);
  const after = fixture(path);
  try {
    assert.deepEqual(after.loadouts.get(actor), { ...initial, reserve: 41 });
  } finally {
    after.db.close();
  }
});
