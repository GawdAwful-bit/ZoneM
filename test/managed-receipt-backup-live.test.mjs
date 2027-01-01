import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { loadConfig } from '../dedicated/server.mjs';
import { runManagedReceiptBackupLive } from '../harness/managed-receipt-backup-live.mjs';
import { openSquadAuthority } from '../src/squad-authority.mjs';
import { openSquadSeedFence } from '../src/squad-seed-store.mjs';
import { openStore } from '../src/store.mjs';

const level = 'l01_escape';
const prefix = 'a'.repeat(24);
const tag = (n) => prefix + String(n).padStart(8, '0');
const squad = { id: tag(1), commander: tag(2), members: [tag(2), tag(3), tag(4)] };

function write(root, name, data) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function fixture(t, { drift = false, seeded = false, corruptSeed } = {}) {
  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, 'zonem-backup-live-fixture-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), temp);
    rmSync(dir, { recursive: true, force: true });
  });
  const game = join(dir, 'Game'), root = join(dir, 'run');
  write(game, 'bin/AnomalyDX11.exe', 'Never executed');
  write(game, 'db/base.db0', 'Fixture archive');
  write(game, 'fsgame.ltx', '$app_data_root$ = true | false | $fs_root$ | appdata\\\n' +
    '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\n');
  let boots = 0, active = false;
  const events = [];
  const start = async (directory) => {
    const config = loadConfig(directory);
    const worker = config.simulationGame, io = join(worker, 'appdata', 'zonem'), saves = join(worker, 'appdata', 'zonem_saves');
    const lock = join(worker, '.zonem-host.lock'), original = config.squadEnrollment;
    assert.equal(config.host, '127.0.0.1');
    assert.ok(config.nativeLootReceipts && config.squadTracking && config.persistSimulation);
    assert.equal(active, false);
    if (!original) assert.equal(existsSync(join(root, 'sealed-bundle', 'bundle.json')), true);
    const runtime = openManagedReceiptRuntime(config.database), store = openStore(config.database, [], true);
    const authority = openSquadAuthority(config.database);
    const binding = runtime.forWorker(level, worker);
    const epoch = String(++boots).padStart(29, '0');
    const manifestName = `zonem-${level}.json`, file = join(saves, manifestName);
    const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    const checkpoint = previous && { stem: previous.stem, marshaled: Boolean(previous.companion) };
    write(worker, '.zonem-host.lock', 'Mock native process is active');
    assert.equal(binding.workerOptions.recoverReceipts({ dir: io, level, checkpoint }), true);
    assert.equal(binding.workerOptions.authorizeBoot({ level, epoch }), true);
    const owner = authority.worker(level, worker);
    if (original) {
      authority.register(squad, owner);
      if (seeded) {
        const db = new DatabaseSync(config.database);
        try {
          openSquadSeedFence(db, authority, { branches: [owner], cohorts: [{ group: squad.id,
            roster: squad.members.map((member, index) => ({ member, engineId: 21 + index,
              section: 'sim_default_stalker_0', lifetime: `e${21 + index}_1` })) }] });
        } finally { db.close(); }
      }
    } else assert.equal(authority.revision(squad.id, owner), 1);
    write(io, 'worker-level.txt', `${level}\n`);
    write(io, 'worker-epoch.txt', `${epoch}\n`);
    write(io, 'squad-epoch.txt', `${epoch}\n`);
    if (original) write(io, 'squad-enroll.txt', `${epoch} ${prefix}\n`);
    active = true;
    events.push(original ? 'start original' : 'start restored');
    let sequence = 0;
    const ids = !original && drift ? [21, 22, 24] : [21, 22, 23];
    const frames = setInterval(() => {
      const rows = squad.members.map((member, index) =>
        `n e${ids[index]}_1 0 0 ${index} 0 1 s sim_default_stalker_0 actors/model - ` +
          `squad=${squad.id}:${member}:${squad.commander}:${squad.members.join(',')}`);
      write(io, 'population-out.txt', [`${++sequence} squad-v1 ${epoch}`, ...rows, 'END', ''].join('\n'));
    }, 20);
    return { async stop() {
      clearInterval(frames);
      const stem = `zonem_${level}_${String(boots).padStart(32, '0')}`;
      const save = (ext) => {
        const bytes = Buffer.from(stem + ext);
        write(saves, stem + ext, bytes);
        return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      };
      try {
        write(saves, manifestName, JSON.stringify({ version: 1, level, stem, ...save('.scop'), companion: save('.scoc'),
          ...(previous && { previous }) }) + '\n');
        write(io, 'quit.txt', `save ${stem}\n`);
        write(io, 'worker-saved.txt', `${stem} marshal\n`);
        rmSync(lock);
        binding.sealShutdown({ dir: io, receiptEpoch: epoch, child: { exitCode: 0, signalCode: null } });
      } finally { try { authority.close(); } finally { try { store.close(); } finally { runtime.close(); } } }
      if (original && corruptSeed) {
        const db = new DatabaseSync(config.database);
        try { db.exec(corruptSeed); } finally { db.close(); }
      }
      events.push(original ? 'stop original' : 'stop restored');
      active = false;
    } };
  };
  return { root, game, events, start };
}

test('native trial orchestrates clean backup and rebind, observes the original squad with enrollment disabled', async (t) => {
  const f = fixture(t, { seeded: true });
  const report = await runManagedReceiptBackupLive({ live: true, source: f.game, root: f.root, port: 25478 },
    { start: f.start, timeoutMs: 1500 });
  assert.equal(report.passed, true);
  assert.deepEqual(f.events, ['start original', 'stop original', 'start restored', 'stop restored']);
  assert.equal(report.original.owner.world, report.restored.owner.world);
  assert.notEqual(report.original.owner.directory, report.restored.owner.directory);
  assert.notEqual(report.original.epoch, report.restored.epoch);
  assert.deepEqual(report.restored.roster, squad);
  assert.match(report.seedCatalogueSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'report.json'), 'utf8')), report);
});

test('trial rejects a malformed or unbound seed before writing a bundle or starting a restored worker', async t => {
  for (const [corruptSeed, message] of [
    ["UPDATE squad_seed_fence SET catalogue='{}'", /Malformed stored squad seed catalogue/],
    [`UPDATE squad_seed_fence SET catalogue=json_set(catalogue,'$.branches[0].world','${'0'.repeat(32)}')`,
      /Squad seed worker is not bound to the supplied level/],
  ]) {
    const f = fixture(t, { seeded: true, corruptSeed });
    await assert.rejects(runManagedReceiptBackupLive({ live: true, source: f.game, root: f.root, port: 25478 },
      { start: f.start, timeoutMs: 1500 }), message);
    assert.deepEqual(f.events, ['start original', 'stop original']);
    assert.equal(existsSync(join(f.root, 'sealed-bundle')), false);
    assert.equal(existsSync(join(f.root, 'restored')), false);
    assert.equal(JSON.parse(readFileSync(join(f.root, 'report.json'), 'utf8')).passed, false);
  }
});

test('native trial rejects a changed stock ID after restore and stops both disposable workers', async (t) => {
  const f = fixture(t, { drift: true });
  await assert.rejects(runManagedReceiptBackupLive({ live: true, source: f.game, root: f.root, port: 25478 },
    { start: f.start, timeoutMs: 1500 }), /commander or native IDs changed/);
  assert.deepEqual(f.events, ['start original', 'stop original', 'start restored', 'stop restored']);
  assert.equal(JSON.parse(readFileSync(join(f.root, 'report.json'), 'utf8')).passed, false);
});

test('native trial needs explicit opt-in and refuses a destination inside the source', async (t) => {
  const f = fixture(t);
  await assert.rejects(runManagedReceiptBackupLive({ source: f.game, root: f.root, port: 25478 }, { start: f.start }), /--live/);
  const unsafe = join(f.game, 'nested-run');
  await assert.rejects(runManagedReceiptBackupLive({ live: true, source: f.game, root: unsafe, port: 25478 },
    { start: f.start }), /outside the source/);
  assert.equal(existsSync(unsafe), false);
  assert.deepEqual(f.events, []);
});
