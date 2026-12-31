import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig, run } from '../dedicated/server.mjs';
import { hasManagedReceiptState, openManagedReceiptRuntime } from '../dedicated/receipt-runtime.mjs';
import { openReceiptJournal, receiptClaimLine } from '../src/receipt-journal.mjs';
import { openStore } from '../src/store.mjs';
import { cordonSpawn } from '../src/world.mjs';

const level = 'l01_escape';
const epoch = (n) => String(n).padStart(29, '0');
const stem = (n) => `zonem_${level}_${String(n).padStart(32, '0')}`;

function write(root, name, data) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-managed-receipts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const game = join(root, 'worker');
  mkdirSync(game);
  const config = 'simulationGame=worker\nbannedFile=\n';
  const configure = (extra = '') => write(root, 'server.cfg', config + extra);
  configure('nativeLootReceipts=true\n');
  write(root, 'accounts.json', '{}');
  const dbPath = join(root, 'data', 'world.sqlite');
  const dir = join(game, 'appdata', 'zonem');
  const saves = join(game, 'appdata', 'zonem_saves');
  return { root, game, configure, dbPath, dir, saves };
}

function checkpointFiles(f, n, checksum = 'original') {
  const manifest = { level, stem: stem(n), sha256: checksum, companion: { size: 1 } };
  write(f.saves, `zonem-${level}.json`, JSON.stringify(manifest) + '\n');
  write(f.dir, 'quit.txt', `save ${manifest.stem}\n`);
  write(f.dir, 'worker-saved.txt', `${manifest.stem} marshal\n`);
  return { stem: manifest.stem, marshaled: true };
}

async function controlledServer(t, fixture) {
  const key = `zonem-managed-receipt-test-${randomUUID()}`;
  const state = { boots: 0, starts: 0, events: [] };
  globalThis[Symbol.for(key)] = {
    async startServer({ simulation }) {
      state.events.push('start server');
      state.simulation = simulation;
      return { port: 25000, close: async () => state.events.push('close server') };
    },
    async startWorker(path, { recoverReceipts, authorizeBoot, persist }) {
      assert.equal(path, fixture.game);
      assert.equal(persist, true);
      const pathToManifest = join(fixture.saves, `zonem-${level}.json`);
      const saved = existsSync(pathToManifest) ? JSON.parse(readFileSync(pathToManifest, 'utf8')) : undefined;
      state.boots++;
      assert.equal(recoverReceipts({ level, dir: fixture.dir,
        checkpoint: saved && { stem: saved.stem, marshaled: Boolean(saved.companion) } }), true);
      const receiptEpoch = epoch(state.boots);
      assert.equal(authorizeBoot({ level, epoch: receiptEpoch }), true);
      write(fixture.dir, 'worker-epoch.txt', `${receiptEpoch}\n`);
      write(fixture.dir, 'worker-level.txt', `${level}\n`);
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
      state.events.push('start worker');
      state.starts++;
      return { dir: fixture.dir, child, receiptEpoch, async stop() {
        state.events.push('stop worker');
        checkpointFiles(fixture, Number(receiptEpoch));
        child.exitCode = 0;
      } };
    },
    connectSimulation(dir, assigned, options) {
      assert.equal(dir, fixture.dir);
      assert.equal(assigned, level);
      state.options = options;
      const journal = options.receiptJournal;
      assert.equal(typeof journal.reserve, 'function');
      assert.equal(options.workerEpoch, epoch(state.boots));
      return { ready: () => true, loot(...args) { state.loot = args; }, close() {
        assert.ok(Array.isArray(journal.list()));
        state.events.push('close simulation');
      } };
    },
  };
  const serverModule = new URL(`../dedicated/server.mjs?fixture=${key}`, import.meta.url).href;
  const exports = new Map([['../src/server.mjs', 'startServer'], ['./worker.mjs', 'startWorker'],
    ['../src/simulation.mjs', 'connectSimulation']]);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === serverModule && exports.has(specifier)) {
        const name = exports.get(specifier);
        const code = `export const ${name}=globalThis[Symbol.for(${JSON.stringify(key)})].${name};`;
        return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => { hooks.deregister(); delete globalThis[Symbol.for(key)]; });
  return { state, start: (await import(serverModule)).run };
}

test('managed server binds the authenticated checkpointed character and recovers only after a sealed stop', async (t) => {
  const f = fixture(t);
  const { start, state } = await controlledServer(t, f);
  const app = await start(f.root);
  const store = openStore(f.dbPath, [], true);
  let grant, characterId;
  try {
    const actor = { ...cordonSpawn(0), id: 'scout' };
    const { world } = store;
    characterId = world.character(actor.id).id;
    const action = { type: 'claim', id: 'corpse', token: 'i-10-1', characterId: randomUUID() };
    state.simulation.loot(actor, action, 0, undefined, () => assert.fail('uncheckpointed record invoked'));
    assert.equal(state.loot[4], undefined);
    world.checkpoint([{ characterId, pose: actor }]);
    let calls = 0;
    const credit = () => { calls++; return 'queued'; };
    state.simulation.loot(actor, action, 1, undefined, credit);
    const bound = state.loot[4];
    assert.equal(bound.characterId, characterId);
    assert.equal(bound({}), 'queued');
    assert.equal(credit.characterId, undefined);
    assert.equal(calls, 1);

    grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
    const oldWorker = { level, epoch: state.options.workerEpoch };
    state.options.receiptJournal.reserve({ worker: oldWorker, sequence: 7, characterId,
      target: action.id, token: action.token, grant });
    write(f.dir, 'commands.txt', receiptClaimLine(oldWorker, 7, action.id, action.token));
    write(f.dir, 'results.txt', `7 attempt-v1 ${oldWorker.epoch} corpse i-10-1\n7 item bandage 1 1 0\n`);
    assert.deepEqual(world.loot.pending(characterId), []);
  } finally { await app.stop(); }
  try {
    assert.deepEqual(state.events.slice(-3), ['close server', 'close simulation', 'stop worker']);
    f.configure();
    await assert.rejects(start(f.root), /Keep nativeLootReceipts enabled/);
    f.configure('nativeLootReceipts=true\n');
    const resumed = await start(f.root);
    try {
      assert.equal(state.options.workerEpoch, epoch(2));
      assert.equal(state.starts, 2);
      assert.deepEqual(state.options.receiptJournal.list(), []);
      assert.deepEqual(store.world.loot.pending(characterId), [grant]);
    } finally { await resumed.stop(); }
    checkpointFiles(f, 2, 'changed');
    await assert.rejects(start(f.root), /last sealed shutdown checkpoint/);
    checkpointFiles(f, 1);
    await assert.rejects(start(f.root), /last sealed shutdown checkpoint/);
    assert.equal(state.starts, 2);
  } finally { store.close(); }
});

test('an unsealed boot can retain the old positive reply but cannot apply its credit', (t) => {
  const f = fixture(t);
  mkdirSync(dirname(f.dbPath), { recursive: true });
  let runtime = openManagedReceiptRuntime(f.dbPath);
  const store = openStore(f.dbPath, [], true);
  try {
    const observer = runtime.forWorker(level, f.game);
    assert.equal(observer.workerOptions.recoverReceipts({ dir: f.dir, level }), true);
    assert.equal(observer.workerOptions.authorizeBoot({ level, epoch: epoch(1) }), true);
    const { receiptJournal } = observer.simulationOptions({ dir: f.dir, receiptEpoch: epoch(1) });
    const claimant = store.world.character('scout').id;
    store.world.checkpoint([{ characterId: claimant, pose: { ...cordonSpawn(0), id: 'scout' } }]);
    const grant = { id: randomUUID(), section: 'bandage', count: 1, condition: 1, ammo: 0 };
    const oldWorker = { level, epoch: epoch(1) };
    receiptJournal.reserve({ worker: oldWorker, sequence: 7, characterId: claimant,
      target: 'corpse', token: 'i-10-1', grant });
    write(f.dir, 'worker-epoch.txt', epoch(1) + '\n');
    write(f.dir, 'worker-level.txt', level + '\n');
    write(f.dir, 'commands.txt', receiptClaimLine(oldWorker, 7, 'corpse', 'i-10-1'));
    const reply = `7 attempt-v1 ${oldWorker.epoch} corpse i-10-1\n7 item bandage 1 1 0\n`;
    write(f.dir, 'results.txt', reply);
    const checkpoint = checkpointFiles(f, 1);
    runtime.close();
    runtime = openManagedReceiptRuntime(f.dbPath);
    const options = runtime.forWorker(level, f.game).workerOptions;
    assert.throws(() => options.recoverReceipts({ dir: f.dir, level, checkpoint }), /verified .* shutdown checkpoint/);
    assert.deepEqual(store.world.loot.pending(claimant), []);
    assert.equal(readFileSync(join(f.dir, 'results.txt'), 'utf8'), reply);
    assert.equal(options.authorizeBoot({ level, epoch: epoch(2) }), false);
    const retained = openReceiptJournal(`${f.dbPath}.native-receipts.sqlite`, { worldId: store.world.worldId });
    try { assert.equal(retained.list().find((entry) => entry.grant.id === grant.id)?.confirmed, true); }
    finally { retained.close(); }
  } finally { try { runtime.close(); } finally { store.close(); } }
});

test('an unsealed boot stays fenced across reopen even when there are no pending credits', (t) => {
  const f = fixture(t);
  mkdirSync(dirname(f.dbPath), { recursive: true });
  let runtime = openManagedReceiptRuntime(f.dbPath);
  try {
    const options = runtime.forWorker(level, f.game).workerOptions;
    assert.equal(options.recoverReceipts({ dir: f.dir, level }), true);
    assert.equal(options.authorizeBoot({ level, epoch: epoch(1) }), true);
  } finally { runtime.close(); }
  write(f.dir, 'worker-epoch.txt', epoch(1) + '\n');
  write(f.dir, 'worker-level.txt', level + '\n');
  const checkpoint = checkpointFiles(f, 1);
  runtime = openManagedReceiptRuntime(f.dbPath);
  try {
    const options = runtime.forWorker(level, f.game).workerOptions;
    assert.throws(() => options.recoverReceipts({ dir: f.dir, level, checkpoint }), /last sealed shutdown checkpoint/);
    assert.equal(options.authorizeBoot({ level, epoch: epoch(2) }), false);
    const clone = join(f.root, 'clone');
    mkdirSync(clone);
    assert.throws(() => runtime.forWorker(level, clone).workerOptions.recoverReceipts({
      dir: join(clone, 'appdata', 'zonem'), level,
    }), /original worker directory/);
  } finally { runtime.close(); }
  assert.equal(readFileSync(join(f.dir, 'worker-epoch.txt'), 'utf8'), epoch(1) + '\n');
});

test('receipt config defaults off and refuses unmanaged or previously populated worlds', async (t) => {
  const f = fixture(t);
  f.configure();
  assert.equal(loadConfig(f.root).nativeLootReceipts, false);
  assert.equal(hasManagedReceiptState(f.dbPath), false);
  f.configure('nativeLootReceipts=true\npersistSimulation=false\n');
  assert.throws(() => loadConfig(f.root), /requires persistent/);
  f.configure('nativeLootReceipts=true\npersistCharacters=false\n');
  assert.throws(() => loadConfig(f.root), /requires persistent/);
  f.configure('nativeLootReceipts=true\n');
  await assert.rejects(run(f.root, { simulation: {} }), /dedicated managed worker lifecycle/);
  mkdirSync(dirname(f.dbPath), { recursive: true });
  const store = openStore(f.dbPath, [], true);
  try {
    const id = store.world.character('scout').id;
    store.world.checkpoint([{ characterId: id, pose: { ...cordonSpawn(0), id: 'scout' } }]);
  } finally { store.close(); }
  assert.throws(() => openManagedReceiptRuntime(f.dbPath), /new disposable character world/);
  assert.equal(hasManagedReceiptState(f.dbPath), false);
});
