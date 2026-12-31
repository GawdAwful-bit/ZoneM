import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startBridge } from '../client/bridge.mjs';
import { createStashBridge, openStashBridgeJournal } from '../client/stash-bridge.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const pose = cordonSpawn(0);
const actor = 'alpha';
const request = 'place-one';
const intent = 'stash-intent ' + request + ' 0 21 itm_backpack_21';
const scene = (sequence) => ({ type: 'scene', seq: sequence, actions: [] });
const armed = (id, rev = 0) => 'stash-payload ' + request + ' ' + id + ' ' + rev;
const stock = { section: 'itm_backpack', count: 1, ammo: 0, condition: 1 };
const binding = (evidence, id) => ({ ...evidence, ...stock, backpackId: id, revision: 0, exclusive: true });

function fixture(t) {
  const root = mkdtempSync(join(resolve('.'), '.zonem-stash-bridge-'));
  const journals = new Set();
  t.after(() => {
    for (const journal of journals) journal.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    root,
    journal() {
      const journal = openStashBridgeJournal(join(root, 'client-stash.sqlite'));
      journals.add(journal);
      return { ...journal, close() { if (journals.delete(journal)) journal.close(); } };
    },
  };
}

const resultFrame = (scope, request, containerId = randomUUID()) => ({
  type: 'stash-result', request, ok: true,
  container: { worldId: scope.worldId, containerId, level: scope.level, revision: 0 },
  position: { level: scope.level, x: pose.x, y: pose.y, z: pose.z },
});

function input(adapter, seq, row, now = 10, canSend = true) {
  const message = scene(seq);
  adapter.attach('head\n' + row + '\nEND\n', message, now, canSend);
  return message.stash;
}

test('custody requires the exact trusted lot, a fresh arm confirmation and a valid scene', async (t) => {
  const { journal } = fixture(t);
  const ledger = journal();
  const scope = { generation: randomUUID(), worldId: '1'.repeat(32), characterId: randomUUID(), level: pose.level };
  const id = randomUUID();
  const foreign = randomUUID();
  let checked = 0, reconcile;
  const adapter = createStashBridge({
    journal: ledger,
    resolveCustody(evidence) { checked++; return reconcile?.(evidence); },
  });
  adapter.session(scope);
  assert.equal(input(adapter, 1, armed(id)), undefined);
  input(adapter, 2, intent + ' 3'); // extra local coordinates or identity
  input(adapter, 3, intent, 10, false);
  await delay(0);
  assert.equal(checked, 0);
  reconcile = (evidence) => ({ ...binding(evidence, id), bagNativeId: 22 });
  input(adapter, 4, intent);
  await delay(0);
  assert.equal(input(adapter, 5, armed(id)), undefined);
  assert.deepEqual(adapter.rows().map((row) => row.split(' ')[0]), ['stash-session']);
  assert.equal(ledger.pending(scope), undefined);

  const next = { ...scope, generation: randomUUID() };
  reconcile = (evidence) => binding(evidence, id);
  adapter.session(next);
  input(adapter, 10, intent);
  await delay(0);
  assert.equal(adapter.rows().at(-1), 'stash-arm ' + request + ' 0 21 itm_backpack_21 ' + id + ' 0');
  assert.equal(input(adapter, 11, armed(foreign)), undefined);
  assert.equal(input(adapter, 12, armed(id), 100, false), undefined);
  assert.equal(ledger.pending(scope), undefined);
  assert.equal(input(adapter, 11, armed(id)), undefined);
  const payload = { request, backpackId: id, revision: 0 };
  assert.deepEqual(input(adapter, 13, armed(id), 100), payload);
  assert.deepEqual(ledger.pending(scope)?.payload, payload);
  assert.equal(input(adapter, 14, armed(id), 1599), undefined);
  assert.deepEqual(input(adapter, 15, armed(id), 1600), payload);

  const valid = resultFrame(scope, request);
  assert.equal(adapter.receive(resultFrame(scope, 'superseded')), undefined);
  assert.equal(adapter.receive({ ...valid, position: { ...valid.position, x: Infinity } }), undefined);
  assert.equal(adapter.receive({ ...valid, container: { ...valid.container, worldId: '2'.repeat(32) } }), undefined);
  assert.equal(adapter.receive({ type: 'stash-result', request, ok: false, code: 'STASH_BUSY' }).ok, false);
  assert.equal(adapter.receive({ type: 'stash-result', request, ok: false, code: 'STASH_BUSY' }), undefined);
  assert.deepEqual(adapter.receive(valid), { ...valid, generation: next.generation });
  assert.equal(adapter.receive(valid), undefined);
  input(adapter, 16, 'stash-ack ' + request); // completion has not been published to Lua
  assert.deepEqual(ledger.pending(scope)?.result, valid);
  assert.match(adapter.rows().at(-1), /^stash-result place-one placed /);
  input(adapter, 17, 'stash-ack ' + request);
  assert.equal(ledger.pending(scope), undefined);
  assert.equal(ledger.arm(scope, payload), false);
  input(adapter, 18, intent);
  await delay(0);
  assert.equal(checked, 2);
  input(adapter, 19, intent.replace(request, 'new-request'));
  await delay(0);
  assert.equal(checked, 3);
  assert.deepEqual(adapter.rows().map((row) => row.split(' ')[0]), ['stash-session']);
});

test('old asynchronous custody approval is discarded and recovery only resumes in the saved scope', async (t) => {
  const { journal } = fixture(t);
  const ledger = journal();
  const scope = { generation: randomUUID(), worldId: '3'.repeat(32), characterId: randomUUID(), level: pose.level };
  const id = randomUUID();
  const late = Promise.withResolvers();
  let previous, signal;
  const transport = createStashBridge({
    journal: ledger, resolveCustody(evidence, options) { previous = evidence; signal = options.signal; return late.promise; },
  });
  transport.session(scope);
  input(transport, 1, intent);
  await delay(0);
  transport.reset();
  assert(signal.aborted);
  const resumed = { ...scope, generation: randomUUID() };
  transport.session(resumed);
  late.resolve(binding(previous, id));
  await delay(0);
  assert.deepEqual(transport.rows().map((row) => row.split(' ')[0]), ['stash-session']);
  assert.equal(input(transport, 1, armed(id)), undefined);

  assert(ledger.arm(scope, { request, backpackId: id, revision: 0 }));
  const placed = resultFrame(scope, request);
  assert(ledger.complete(scope, placed));
  ledger.close();
  const resumedJournal = journal();
  const recovered = createStashBridge({ journal: resumedJournal, resolveCustody: () => assert.fail('re-resolved paid custody') });
  for (const scopeChange of [
    { worldId: '4'.repeat(32) }, { characterId: randomUUID() }, { level: 'l02_garbage' },
  ]) {
    recovered.session({ ...scope, ...scopeChange, generation: randomUUID() });
    assert.equal(input(recovered, 1, armed(id)), undefined);
    assert.deepEqual(recovered.rows().map((row) => row.split(' ')[0]), ['stash-session']);
  }
  recovered.session(resumed);
  assert.equal(recovered.rows().at(-1), 'stash-resume ' + request + ' ' + id + ' 0');
  assert.equal(recovered.receive(resultFrame(scope, request)), undefined);
  assert.equal(input(recovered, 1, armed(id)), undefined);
  assert.ok(recovered.rows().at(-1).includes(placed.container.containerId));
  input(recovered, 2, 'stash-ack ' + request);
  assert.equal(resumedJournal.pending(scope), undefined);
});

function read(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function waitFor(t, label, predicate) {
  const deadline = performance.now() + 4000;
  do {
    t.signal.throwIfAborted();
    const result = predicate();
    if (result) return result;
    await delay(20, undefined, { signal: t.signal });
  } while (performance.now() < deadline);
  assert.fail('Timed out waiting for ' + label);
}

test('authenticated TLS bridge recovers a committed placement after losing the reply',
  { timeout: 15000 }, async (t) => {
    const { root, journal } = fixture(t);
    const path = join(root, 'world.sqlite');
    const id = randomUUID();
    const db = new DatabaseSync(path);
    let character, worldId;
    try {
      const world = openWorld(db);
      ({ worldId } = world);
      character = world.character(actor).id;
      world.checkpoint([{ characterId: character, pose: { ...pose, id: actor } }]);
      openInventory(db, { isStockSection: (section) => section === stock.section }).grant(character, id, stock);
    } finally { db.close(); }
    const area = new Map();
    const calls = [];
    const release = Promise.withResolvers();
    let inspections = 0, snapshots = 0, committed;
    const worker = {
      async send(op, ref) {
        calls.push(op);
        if (op === 'probe') return { status: 'anchor', position: { ...ref.position, levelVertex: 10, gameVertex: 20 } };
        if (op === 'create') area.set(ref.containerId, { status: 'ready', position: {
          ...ref.position, levelVertex: 10,
        }, nativeId: 100, items: [] });
        if (op === 'inspect' && ++inspections === 2) {
          committed = ref.containerId;
          await release.promise;
        }
        return area.get(ref.containerId);
      },
      async snapshot() { return { stem: 'save-' + ++snapshots }; },
    };
    const transport = createCertificate('127.0.0.1');
    const token = '5'.repeat(64);
    const server = await startServer({
      port: 0, accounts: { [actor]: token }, dbPath: path, playtest: true, transport,
      stashPlacement: {
        enabled: true, playerIds: [actor], openAuthority: openStashWorld, placement: (live) => live.pose,
        reachable: () => true, canSpend: (live, lot) => live.characterId === character && lot === id,
        workerFor: () => worker,
      },
    });
    const config = { host: '127.0.0.1', port: server.port, id: actor, token, build: PLAYTEST, caPem: transport.cert };
    const events = [], errors = [];
    const frameFile = join(root, 'scene.txt');
    let bridge, ledger, timer, currentRow = '', gameSeq = 0;
    function game() {
      const frame = read(frameFile);
      const key = frame?.split(' ')[0];
      const place = read(join(root, 'world.txt'))?.split(' ')[1] ?? 0;
      writeFileSync(join(root, 'actor.txt'), [
        'ZM2', ++gameSeq, pose.level, pose.x, pose.y, pose.z, place, 0, pose.yaw,
      ].join(' ') + '\n');
      if (key) {
        const native = [key + ' ' + gameSeq + ' 1 wpn_pm 8 32'];
        if (frame.split('\n').some((row) => row.startsWith('v '))) native.push('v');
        if (currentRow) native.push(currentRow);
        writeFileSync(join(root, 'native.txt'), [...native, 'END', ''].join('\n'));
      }
    }
    function launch(resolveCustody) {
      ledger = journal();
      bridge = startBridge(root, config, {
        stash: createStashBridge({ journal: ledger, resolveCustody }),
        onEvent: (event) => events.push(event), onError: (error) => errors.push(error),
      });
    }
    const line = (prefix) => read(frameFile)?.split('\n').find((row) => row.startsWith(prefix));
    try {
      assert.throws(() => startBridge(root, { ...config, caPem: undefined }, { stash: {} }), /authenticated playtest over TLS/);
      let approved = 0;
      launch((evidence) => {
        approved++;
        assert.deepEqual([evidence.worldId, evidence.characterId, evidence.nativeName], [worldId, character, 'itm_backpack_21']);
        return binding(evidence, id);
      });
      timer = setInterval(game, 30);
      const first = await waitFor(t, 'first authenticated stash session', () => line('stash-session '));
      await waitFor(t, 'initial normal scene', () => events.some((event) => event.type === 'scene'));
      currentRow = armed(id);
      await delay(120);
      assert.deepEqual(calls, []);
      currentRow = intent;
      await waitFor(t, 'trusted arm directive', () => line('stash-arm '));
      currentRow = armed(id);
      const containerId = await waitFor(t, 'committed stash', () => committed);
      bridge.stop();
      ledger.close();
      await waitFor(t, 'old admission to close', () => server.stats().online === 0);
      release.resolve();
      assert.equal(events.some((event) => event.type === 'stash-result'), false);

      currentRow = '';
      launch(() => assert.fail('Looked up custody again for the same placement'));
      const second = await waitFor(t, 'replacement authenticated stash session', () => {
        const value = line('stash-session ');
        return value && value !== first && value;
      });
      assert.notEqual(second, first);
      assert.equal(await waitFor(t, 'durable request resume', () => line('stash-resume ')),
        'stash-resume ' + request + ' ' + id + ' 0');
      currentRow = armed(id);
      const placed = await waitFor(t, 'single durable result', () => {
        assert.deepEqual(errors, []);
        const result = events.find((event) => event.type === 'stash-result');
        if (result) assert.equal(result.ok, true, JSON.stringify({ result, calls }));
        return result;
      });
      assert.equal(placed.container.containerId, containerId);
      assert.equal(placed.generation, second.split(' ')[1]);
      assert.equal(placed.position.level, pose.level);
      await waitFor(t, 'committed native result', () => line('stash-result '));
      currentRow = 'stash-ack ' + request;
      await waitFor(t, 'native result acknowledgement', () => !ledger.pending({ worldId, characterId: character }));
      assert.deepEqual(errors, []);
      assert.equal(approved, 1);
      assert.equal(calls.filter((op) => op === 'create').length, 1);
      assert.equal(snapshots, 2);
      assert.equal(events.filter((event) => event.type === 'stash-result' && event.ok).length, 1);
      const sent = events.filter((event) => event.type === 'native' && event.stash);
      assert(sent.length >= 2);
      for (const event of sent) assert.deepEqual(event.stash, { request, backpackId: id, revision: 0 });
    } finally {
      clearInterval(timer);
      release.resolve();
      bridge?.stop();
      ledger?.close();
      await server.close();
    }
  });
