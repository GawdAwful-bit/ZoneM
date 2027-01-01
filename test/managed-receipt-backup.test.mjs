import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { backupManagedReceiptBundle, backupWorkerBundle, backupWorld, restoreManagedReceiptBundle,
  restoreWorkerBundle, restoreWorld } from '../dedicated/backup.mjs';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { openReceiptJournal, receiptClaimLine } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const level = 'l01_escape';
const epoch = '1'.padStart(29, '0');
const worker = { level, epoch };
const boot = `${epoch}\n`;
const stamp = (char) => `zonem_${level}_${char.repeat(32)}`;

function write(root, name, data) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function fixture(t, { reply = 'positive', seal = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-managed-receipt-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const game = join(root, 'stock'), source = join(root, 'server'), host = join(source, 'worker');
  const worldPath = join(source, 'world.sqlite');
  const io = join(host, 'appdata', 'zonem'), saves = join(host, 'appdata', 'zonem_saves');
  const manifest = join(saves, `zonem-${level}.json`);
  const bundle = join(root, 'bundle'), target = join(root, 'restored');
  write(game, 'bin/AnomalyDX11.exe', 'Fixture only');
  write(game, 'db/base.db0', 'Fixture archive');
  write(game, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  write(source, 'server.cfg', 'database=world.sqlite\nsimulationGame=worker\nnativeLootReceipts=true\n');
  write(source, 'accounts.json', '{"fixture":"not copied"}');
  write(host, '.zonem-host', 'Fixture provision');
  const runtime = openManagedReceiptRuntime(worldPath);
  const store = openStore(worldPath, [], true);
  const characterId = store.world.character('scout').id;
  const worldId = store.world.worldId;
  const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
  try {
    const binding = runtime.forWorker(level, host);
    assert.equal(binding.workerOptions.recoverReceipts({ dir: io, level }), true);
    assert.equal(binding.workerOptions.authorizeBoot(worker), true);
    const opened = { dir: io, receiptEpoch: epoch, child: { exitCode: 0, signalCode: null } };
    const { receiptJournal } = binding.simulationOptions(opened);
    store.world.checkpoint([{ characterId, pose: { ...cordonSpawn(0), id: 'scout' } }]);
    receiptJournal.reserve({ worker, sequence: 3, target: 'body', token: 'i-10-1', characterId, grant });
    write(io, 'worker-level.txt', `${level}\n`);
    write(io, 'worker-epoch.txt', boot);
    write(io, 'quit.txt', `save ${stamp('a')}\n`);
    write(io, 'worker-saved.txt', `${stamp('a')} marshal\n`);
    write(io, 'commands.txt', receiptClaimLine(worker, 3, 'body', 'i-10-1'));
    const result = reply === 'positive' ? `3 attempt-v1 ${epoch} body i-10-1\n3 item bandage 1 1 0\n` : '3 none\n';
    write(io, 'results.txt', result);
    const generation = (tag) => {
      const stem = stamp(tag);
      const file = (ext) => {
        const data = Buffer.from(`${stem}:${ext}`);
        write(saves, stem + ext, data);
        return { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
      };
      return { version: 1, level, stem, ...file('.scop'), companion: file('.scoc') };
    };
    write(saves, `zonem-${level}.json`, JSON.stringify({ ...generation('a'), previous: generation('b') }) + '\n');
    if (seal) binding.sealShutdown(opened);
  } finally { try { store.close(); } finally { runtime.close(); } }
  return { root, game, source, host, worldPath, io, manifest, bundle, target, characterId, worldId, grant };
}

test('coordinated restore preserves sealed files and binds the original identity to fresh private workers', async (t) => {
  const f = fixture(t);
  assert.equal(await backupManagedReceiptBundle(f.source, f.bundle), f.bundle);
  assert.equal(await restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), f.target);
  const destination = join(f.target, 'workers', level);
  const dir = join(destination, 'appdata', 'zonem');
  const saves = join(destination, 'appdata', 'zonem_saves');
  const worldPath = join(f.target, 'world.sqlite');
  assert.equal(existsSync(join(f.target, 'accounts.json')), false);
  assert.equal(existsSync(join(f.target, 'server.cfg')), false);
  assert.deepEqual(readFileSync(join(saves, `zonem-${level}.json`)), readFileSync(f.manifest));
  assert.ok(existsSync(join(saves, stamp('b') + '.scoc')));
  assert.deepEqual(readFileSync(join(dir, 'results.txt')), readFileSync(join(f.io, 'results.txt')));
  const restored = openManagedReceiptRuntime(worldPath);
  const world = openStore(worldPath, [], true);
  try {
    assert.equal(world.world.worldId, f.worldId);
    assert.deepEqual(world.world.loot.pending(f.characterId), []);
    const options = restored.forWorker(level, destination).workerOptions;
    const context = { dir, level, checkpoint: { stem: stamp('a'), marshaled: true } };
    assert.equal(options.recoverReceipts(context), true);
    assert.equal(options.recoverReceipts(context), true);
    assert.deepEqual(world.world.loot.pending(f.characterId), [f.grant]);
    assert.equal(options.authorizeBoot({ level, epoch: '2'.padStart(29, '0') }), true);
  } finally { try { world.close(); } finally { restored.close(); } }
  const sourceJournal = openReceiptJournal(f.worldPath + '.native-receipts.sqlite', { worldId: f.worldId });
  try { assert.equal(sourceJournal.list()[0].confirmed, false); } finally { sourceJournal.close(); }
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), { code: 'EEXIST' });
});

test('managed backup refuses active, unsealed and ambiguous workers and leaves evidence in place', async (t) => {
  const locked = fixture(t);
  const lock = join(locked.host, '.zonem-host.lock');
  writeFileSync(lock, 'Existing lock', { flag: 'wx' });
  await assert.rejects(backupManagedReceiptBundle(locked.source, locked.bundle), /worker is locked/i);
  assert.equal(readFileSync(lock, 'utf8'), 'Existing lock');
  const busy = fixture(t);
  const writer = new DatabaseSync(busy.worldPath + '.native-receipts.sqlite');
  try {
    writer.exec('BEGIN IMMEDIATE');
    await assert.rejects(backupManagedReceiptBundle(busy.source, busy.bundle), /Cannot lock/);
    assert.equal(existsSync(join(busy.host, '.zonem-host.lock')), false);
  } finally { writer.close(); }
  const unsealed = fixture(t, { seal: false });
  await assert.rejects(backupManagedReceiptBundle(unsealed.source, unsealed.bundle), /sealed worker shutdown/);
  const ambiguous = fixture(t, { reply: 'ambiguous' });
  await assert.rejects(backupManagedReceiptBundle(ambiguous.source, ambiguous.bundle), /no definitive retained claim reply/);
  assert.equal(readFileSync(join(ambiguous.io, 'results.txt'), 'utf8'), '3 none\n');
  for (const { bundle } of [locked, busy, unsealed, ambiguous]) assert.equal(existsSync(bundle), false);
});

test('managed restore rejects corrupt proof and ordinary paths reject managed worlds or bundles', async (t) => {
  const f = fixture(t);
  await assert.rejects(backupWorld(f.source, join(f.root, 'ordinary.sqlite')), /with-managed-receipts/);
  await assert.rejects(backupWorkerBundle(f.source, f.bundle), /with-managed-receipts/);
  await backupManagedReceiptBundle(f.source, f.bundle);
  const sourceCopy = join(f.root, 'bare.sqlite');
  copyFileSync(join(f.bundle, 'world.sqlite'), sourceCopy);
  const ordinary = join(f.root, 'ordinary');
  write(ordinary, 'server.cfg', 'database=world.sqlite\n');
  openStore(join(ordinary, 'world.sqlite'), [], true).close();
  assert.equal(await backupWorld(ordinary, join(ordinary, 'snapshot.sqlite')), join(ordinary, 'snapshot.sqlite'));
  await assert.rejects(restoreWorld(ordinary, sourceCopy), /with-managed-receipts/);
  await assert.rejects(restoreWorkerBundle(ordinary, f.bundle, f.target), /with-managed-receipts/);
  write(join(f.bundle, 'workers', level, 'appdata', 'zonem'), 'worker-saved.txt', `${stamp('b')} marshal\n`);
  await assert.rejects(restoreManagedReceiptBundle(f.source, f.bundle, f.target, f.game), /proof checksum mismatch/);
  assert.equal(existsSync(f.target), false);
});
