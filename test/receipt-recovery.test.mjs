import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { provisionWorker } from '../dedicated/worker.mjs';
import { openReceiptJournal } from '../src/receipt-journal.mjs';
import { createWorkerReceiptRecovery } from '../src/receipt-recovery.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const level = 'l01_escape';
const epoch = '1'.padStart(29, '0');
const stem = `zonem_${level}_${'a'.repeat(32)}`;
const item = '7 item ammo_9x18_fmj 1 1 7\n';
const reply = `7 attempt-v1 ${epoch} 17 i-17-100\n${item}`;
const command = `7 claim 17 i-17-100 receipt-v1 ${epoch}\n`;

function write(root, name, value) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function character(world, name) {
  const { id } = world.character(name);
  world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: name } }]);
  return id;
}

function fixture(t, { oldCommand = command, result = reply, oldLevel = level, saved = stem, additionalEpoch } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-startup-receipt-'));
  const source = join(root, 'Game'), worker = join(root, 'worker');
  for (const [name, value] of Object.entries({
    'bin/AnomalyDX11.exe': 'Synthetic process stand-in',
    'db/base.db0': 'Fixture archive',
    'fsgame.ltx': '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n',
  })) write(source, name, value);
  provisionWorker(source, worker);
  const dir = join(worker, 'appdata', 'zonem'), saves = join(worker, 'appdata', 'zonem_saves');
  const files = {
    'worker-epoch.txt': epoch + '\n', 'worker-level.txt': oldLevel + '\n', 'commands.txt': oldCommand,
    'results.txt': result, 'quit.txt': `save ${stem}\n`, 'worker-saved.txt': `${saved} marshal\n`,
  };
  for (const [name, value] of Object.entries(files)) write(dir, name, value);
  const native = Buffer.from('Native shutdown checkpoint fixture'), script = Buffer.from('Marshal state fixture');
  const fingerprint = (payload) => ({ size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') });
  write(saves, stem + '.scop', native);
  write(saves, stem + '.scoc', script);
  write(saves, `zonem-${level}.json`, JSON.stringify({ version: 1, level, stem, ...fingerprint(native), companion: fingerprint(script) }));

  const store = openStore(join(root, 'world.sqlite'), [], true);
  const journalPath = join(root, 'receipts.sqlite');
  let journal = openReceiptJournal(journalPath, { worldId: store.world.worldId });
  t.after(() => {
    journal.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const claimant = character(store.world, 'scout'), other = character(store.world, 'guide');
  const grant = { id: randomUUID(), section: 'ammo_9x18_fmj', count: 1, condition: 1, ammo: 7 };
  const claim = { worker: { level, epoch: additionalEpoch ?? epoch }, characterId: claimant,
    sequence: 7, target: '17', token: 'i-17-100', grant };
  journal.reserve(claim);
  return { worker, dir, files, claim, claimant, other, grant, world: store.world,
    get journal() { return journal; },
    reopen() {
      journal.close();
      journal = openReceiptJournal(journalPath, { worldId: store.world.worldId });
    },
  };
}

async function workerAdapter(t) {
  const key = `zonem-receipt-start-${randomUUID()}`;
  const workers = [];
  globalThis[Symbol.for(key)] = (_executable, args) => {
    const child = new EventEmitter();
    Object.assign(child, { args, exitCode: null, signalCode: null });
    workers.push(child);
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  t.after(() => delete globalThis[Symbol.for(key)]);
  const target = new URL(`../dedicated/worker.mjs?fixture=${key}`, import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === target && specifier === 'node:child_process') {
        const stub = `export const spawn = globalThis[Symbol.for(${JSON.stringify(key)})];`;
        return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  try { return { start: (await import(target)).startWorker, workers }; }
  finally { hooks.deregister(); }
}

function unchanged({ dir, files }) {
  for (const [name, value] of Object.entries(files)) assert.equal(readFileSync(join(dir, name), 'utf8'), value);
}

test('managed startup retries credit for the original claimant before clearing the old mailbox or spawning', async (t) => {
  const data = fixture(t);
  const { worker, dir, world, claim, claimant, other, grant } = data;
  const { start, workers } = await workerAdapter(t);
  const originalAmmo = world.loadouts.get(claimant).reserve;
  data.reopen();
  const interrupted = createWorkerReceiptRecovery({ journal: data.journal, confirmLoot(id, item) {
    assert.ok(existsSync(join(worker, '.zonem-host.lock')));
    assert.equal(id, claimant);
    assert.deepEqual(item, grant);
    unchanged(data);
    assert.equal(world.confirmLoot(id, item), 'queued');
    throw Error('Interrupted after the original world credit');
  } });
  await assert.rejects(start(worker, { persist: true, recoverReceipts: interrupted }), /Interrupted after/);
  assert.equal(workers.length, 0);
  assert.equal(existsSync(join(worker, '.zonem-host.lock')), false);
  unchanged(data);
  assert.deepEqual(data.journal.list(), [{ ...claim, confirmed: true }]);

  data.reopen();
  const recoverReceipts = createWorkerReceiptRecovery({ journal: data.journal, confirmLoot: world.confirmLoot });
  const host = await start(worker, { persist: true, recoverReceipts });
  try {
    assert.equal(workers.length, 1);
    assert.ok(host.child.args.includes(`server(${stem}/single/alife/load)`));
    assert.notEqual(host.receiptEpoch, epoch);
    assert.equal(readFileSync(join(dir, 'worker-epoch.txt'), 'utf8'), host.receiptEpoch + '\n');
    assert.equal(existsSync(join(dir, 'results.txt')), false);
    assert.equal(existsSync(join(dir, 'commands.txt')), false);
    assert.deepEqual(data.journal.list(), []);
    assert.deepEqual(world.loot.pending(claimant), [grant]);
    assert.deepEqual(world.loot.pending(other), []);
    assert.equal(world.loadouts.get(claimant).reserve, originalAmmo + grant.ammo);
  } finally {
    host.child.exitCode = 0;
    host.child.emit('close', 0, null);
    await assert.rejects(host.stop(), /exited before a save could be requested/);
  }
});

test('an old positive reply is durable but cannot credit against a periodic or mismatched native save', async (t) => {
  const data = fixture(t, { saved: 'unrelated', oldCommand: `7 claim 17 i-17-100 receipt-v1 ${epoch}\n`,
    result: reply });
  const { start, workers } = await workerAdapter(t);
  const hook = createWorkerReceiptRecovery({ journal: data.journal, confirmLoot: data.world.confirmLoot });
  await assert.rejects(start(data.worker, { persist: true, recoverReceipts: hook }), /verified .* shutdown checkpoint/);
  assert.equal(workers.length, 0);
  assert.deepEqual(data.journal.list(), [{ ...data.claim, confirmed: true }]);
  assert.deepEqual(data.world.loot.pending(data.claimant), []);
  unchanged(data);
});

test('managed startup settles an exact pre-release rejection without a shutdown checkpoint or a credit', async (t) => {
  const negative = `7 rejected-v1 ${epoch} 17 i-17-100\n`;
  const oldCommand = `7 claim 17 i-17-100 receipt-v1 ${epoch}\n`;
  const data = fixture(t, { saved: 'unrelated', result: negative, oldCommand });
  data.reopen();
  const { start, workers } = await workerAdapter(t);
  const recoverReceipts = createWorkerReceiptRecovery({ journal: data.journal,
    confirmLoot: () => assert.fail('pre-release rejection credited') });
  const host = await start(data.worker, { persist: true, recoverReceipts });
  try {
    assert.equal(workers.length, 1);
    assert.deepEqual(data.journal.list(), []);
    assert.equal(data.journal.lastSequence(data.claim.worker), 7);
    assert.deepEqual(data.world.loot.pending(data.claimant), []);
    assert.equal(existsSync(join(data.dir, 'results.txt')), false);
  } finally {
    host.child.exitCode = 0;
    host.child.emit('close', 0, null);
    await assert.rejects(host.stop(), /exited before a save could be requested/);
  }
});

test('ambiguous startup evidence blocks spawn without changing the journal or previous mailboxes', async (t) => {
  const { start, workers } = await workerAdapter(t);
  for (const [override, error] of [
    [{ result: '7 none\n' }, /definitive .* reply/],
    [{ result: '7 error\n' }, /definitive .* reply/],
    [{ result: item }, /definitive .* reply/],
    [{ oldCommand: '7 claim 17 i-17-100\n', result: item }, /exact published .* claim/],
    [{ oldCommand: '7 claim 17 i-17-100\n', result: `7 rejected-v1 ${epoch} 17 i-17-100\n` }, /exact published .* claim/],
    [{ oldCommand: `7 claim 17 i-17-100 receipt-v1 ${epoch}\n`,
      result: `7 rejected-v1 ${epoch} 17 i-17-101\n` }, /definitive .* reply/],
    [{ oldCommand: `7 claim 17 i-17-100 receipt-v1 ${epoch}\n`,
      result: `7 attempt-v1 ${epoch} 17 i-17-100\n7 none\n` }, /definitive .* reply/],
    [{ result: reply.trimEnd() }, /definitive .* reply/],
    [{ result: reply.replace('1 1 7', '1 1 6') }, /does not match/],
    [{ oldCommand: command.replace('i-17-100', 'i-17-101') }, /exact published .* claim/],
    [{ oldLevel: 'l02_garbage' }, /original .* worker epoch/],
    [{ additionalEpoch: '2'.padStart(29, '0') }, /original .* worker epoch/],
  ]) {
    const data = fixture(t, override);
    const hook = createWorkerReceiptRecovery({ journal: data.journal, confirmLoot: data.world.confirmLoot });
    await assert.rejects(start(data.worker, { persist: true, recoverReceipts: hook }), error);
    assert.deepEqual(data.journal.list(), [{ ...data.claim, confirmed: false }]);
    assert.deepEqual(data.world.loot.pending(data.claimant), []);
    unchanged(data);
  }
  assert.equal(workers.length, 0);
});

test('startup does not invoke receipt recovery without an exclusive worker lock', async (t) => {
  const data = fixture(t);
  const { start, workers } = await workerAdapter(t);
  const lock = join(data.worker, '.zonem-host.lock');
  writeFileSync(lock, 'prior worker lock', { flag: 'wx' });
  await assert.rejects(start(data.worker, { persist: true, recoverReceipts: () => assert.fail('Recovery ran without the lock') }),
    /Worker is locked/);
  assert.equal(readFileSync(lock, 'utf8'), 'prior worker lock');
  assert.equal(workers.length, 0);
  unchanged(data);
});
