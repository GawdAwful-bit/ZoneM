import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openReceiptJournal } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const worker = { level: 'l01_escape', epoch: '1'.padStart(29, '0') };
const restarted = { ...worker, epoch: '2'.padStart(29, '0') };
const otherZone = { ...worker, level: 'l02_garbage' };
const makeIntent = (characterId = randomUUID()) => ({
  characterId, worker, sequence: 7, target: '17', token: 'i-17-100',
  grant: { id: randomUUID(), section: 'ammo_9x18_fmj', count: 1, condition: 1, ammo: 7 },
});
const reply = `7 attempt-v1 ${worker.epoch} 17 i-17-100\r\n7 item ammo_9x18_fmj 1 1 7\r\n`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-receipt-journal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, journalPath: join(dir, 'native-receipts.sqlite'), worldPath: join(dir, 'world.sqlite') };
}

function character(world, name) {
  const { id } = world.character(name);
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: name } }]);
  return id;
}

function crashWith(input, work) {
  const source = `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { openReceiptJournal } from ${JSON.stringify(new URL('../src/receipt-journal.mjs', import.meta.url).href)};
    import { openStore } from ${JSON.stringify(new URL('../src/store.mjs', import.meta.url).href)};
    const input = JSON.parse(process.argv[1]);
    const journal = openReceiptJournal(input.journalPath, input.options);
    ${work}
  `;
  const { status, stderr, error } = spawnSync(process.execPath, ['--input-type=module', '-e', source, JSON.stringify(input)], {
    encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  assert.ifError(error);
  assert.equal(status, 23, stderr);
}

test('recovers the original claimant after a mailbox-only reply, then replays a committed world credit once', (t) => {
  const paths = fixture(t);
  const initial = openStore(paths.worldPath, [], true);
  let claim, other, options, originalReserve;
  try {
    claim = makeIntent(character(initial.world, 'scout'));
    other = character(initial.world, 'guide');
    originalReserve = initial.world.loadouts.get(claim.characterId).reserve;
    options = { worldId: initial.world.worldId };
  } finally { initial.close(); }

  const input = { ...paths, claim, options, reply };
  crashWith(input, `
    journal.reserve(input.claim);
    writeFileSync(join(input.dir, 'worker-epoch.txt'), input.claim.worker.epoch + '\\n');
    writeFileSync(join(input.dir, 'results.txt'), input.reply);
    process.exit(23);
  `);
  {
    const journal = openReceiptJournal(paths.journalPath, options);
    try {
      assert.deepEqual(journal.list(), [{ ...claim, confirmed: false }]);
    } finally { journal.close(); }
  }
  crashWith(input, `
    const epoch = readFileSync(join(input.dir, 'worker-epoch.txt'), 'utf8').trim();
    const result = readFileSync(join(input.dir, 'results.txt'), 'utf8');
    if (!journal.recordReply({ ...input.claim.worker, epoch }, result)?.confirmed) process.exit(24);
    process.exit(23);
  `);
  // Recovery of a durably recorded reply no longer depends on the mailbox.
  rmSync(join(paths.dir, 'results.txt'));
  // The child dies with the world credit committed and the journal's deletion uncommitted.
  crashWith(input, `
    const { world } = openStore(input.worldPath, [], true);
    journal.apply(input.claim.grant.id, (characterId, grant) => {
      if (world.confirmLoot(characterId, grant) !== 'queued') process.exit(24);
      process.exit(23);
    });
  `);
  const store = openStore(paths.worldPath, [], true);
  const journal = openReceiptJournal(paths.journalPath, options);
  try {
    const { world } = store;
    assert.deepEqual(journal.list(), [{ ...claim, confirmed: true }]);
    assert.deepEqual(world.loot.pending(claim.characterId), [claim.grant]);
    assert.deepEqual(world.loot.pending(other), []);
    assert.equal(journal.apply(claim.grant.id, world.confirmLoot), 'pending');
    assert.equal(journal.apply(claim.grant.id, () => assert.fail('applied settled receipt')), undefined);
    assert.deepEqual(world.loot.pending(claim.characterId), [claim.grant]);
    assert.deepEqual(world.loot.pending(other), []);
    assert.equal(world.loadouts.get(claim.characterId).reserve, originalReserve + claim.grant.ammo);
    assert.equal(world.loadouts.get(other).reserve, originalReserve);
    assert.deepEqual(journal.list(), []);
    assert.equal(journal.lastSequence(worker), claim.sequence);
    assert.equal(journal.recordReply(worker, reply), undefined);
  } finally {
    journal.close();
    store.close();
  }
});

test('binds a receipt to its private worker, sequence, exact item and original claimant', (t) => {
  const { journalPath } = fixture(t);
  const options = { worldId: 'a'.repeat(32), maxPending: 2 };
  const journal = openReceiptJournal(journalPath, options);
  const second = openReceiptJournal(journalPath, options);
  const claim = makeIntent();
  try {
    assert.deepEqual(journal.reserve(claim), { ...claim, confirmed: false });
    assert.deepEqual(second.reserve(claim), journal.list()[0]);
    assert.throws(() => second.reserve({ ...claim, characterId: randomUUID() }), /conflicts/);
    assert.throws(() => second.reserve({ ...claim, sequence: 8, grant: makeIntent().grant }), /UNIQUE/);
    assert.equal(second.recordReply(restarted, reply), undefined);
    assert.equal(second.recordReply(otherZone, reply), undefined);
    for (const invalid of ['7 item ammo_9x18_fmj 1 1 7\n', reply.replace(/^7/, '6'), '7 none\n', '7 error\n', reply.trimEnd()])
      assert.equal(second.recordReply(worker, invalid), undefined);
    assert.throws(() => second.recordReply(worker, reply.replace('1 1 7', '1 1 6')), /does not match/);
    assert.equal(journal.apply(claim.grant.id, () => assert.fail('applied unconfirmed receipt')), undefined);
    const confirmed = { ...claim, confirmed: true };
    assert.deepEqual(second.recordReply(worker, reply), confirmed);
    assert.deepEqual(journal.recordReply(worker, reply), confirmed);
    assert.equal(second.discardUnpublished(worker, 7, claim.grant.id), false);
    const next = { ...makeIntent(), worker: restarted };
    assert.deepEqual(second.reserve(next), { ...next, confirmed: false });
    assert.throws(() => journal.reserve({ ...makeIntent(), worker: otherZone }), /full/);
    assert.equal(journal.discardUnpublished(worker, 7, next.grant.id), false);
    assert.equal(journal.discardUnpublished(restarted, 7, next.grant.id), true);
    assert.throws(() => second.reserve(next), /already used/);
    assert.deepEqual(journal.list(restarted), []);
    assert.deepEqual(journal.list(worker), [confirmed]);
    assert.throws(() => openReceiptJournal(journalPath, { worldId: 'b'.repeat(32) }), /different world/);
    assert.equal(second.apply(claim.grant.id, (characterId, grant) => {
      assert.equal(characterId, claim.characterId);
      assert.deepEqual(grant, claim.grant);
      return 'acknowledged';
    }), 'acknowledged');
  } finally {
    second.close();
    journal.close();
  }
});

test('journals while the world database is write locked and keeps the receipt after failed credit', (t) => {
  const { journalPath, worldPath } = fixture(t);
  const store = openStore(worldPath, [], true);
  const journal = openReceiptJournal(journalPath, { worldId: store.world.worldId });
  const lock = new DatabaseSync(worldPath);
  try {
    const claim = makeIntent(character(store.world, 'scout'));
    assert.throws(() => openReceiptJournal(worldPath, { worldId: store.world.worldId }), /separate SQLite file/);
    lock.exec('BEGIN IMMEDIATE');
    journal.reserve(claim);
    journal.recordReply(worker, reply);
    assert.throws(() => journal.apply(claim.grant.id, store.world.confirmLoot), /locked/);
    assert.deepEqual(journal.list(), [{ ...claim, confirmed: true }]);
    assert.throws(() => journal.apply(claim.grant.id, () => undefined), /did not confirm/);
    assert.deepEqual(store.world.loot.pending(claim.characterId), []);
    lock.exec('ROLLBACK');
    assert.equal(journal.apply(claim.grant.id, store.world.confirmLoot), 'queued');
    assert.deepEqual(store.world.loot.pending(claim.characterId), [claim.grant]);
  } finally {
    lock.close();
    journal.close();
    store.close();
  }
});

test('legacy intents need bound evidence and unproven confirmations cannot migrate', (t) => {
  const { journalPath } = fixture(t);
  const options = { worldId: 'a'.repeat(32) };
  const claim = makeIntent();
  let journal = openReceiptJournal(journalPath, options);
  try { journal.reserve(claim); } finally { journal.close(); }
  const legacy = () => {
    const db = new DatabaseSync(journalPath);
    try { db.exec('UPDATE receipt_journal SET version=1'); } finally { db.close(); }
  };
  legacy();
  journal = openReceiptJournal(journalPath, options);
  try {
    assert.equal(journal.recordReply(worker, '7 item ammo_9x18_fmj 1 1 7\n'), undefined);
    assert.equal(journal.list()[0].confirmed, false);
    assert.equal(journal.recordReply(worker, reply).confirmed, true);
  } finally { journal.close(); }
  legacy();
  assert.throws(() => openReceiptJournal(journalPath, options), /require reconciliation/);
  const db = new DatabaseSync(journalPath);
  try {
    assert.equal(db.prepare('SELECT version FROM receipt_journal').get().version, 1);
    assert.equal(db.prepare('SELECT confirmed FROM receipt_intents').get().confirmed, 1);
  } finally { db.close(); }
});
