import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from '../client/session.mjs';
import { loadConfig, run } from '../dedicated/server.mjs';
import { createRotation, createStockRotation } from '../src/rotation.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const agroprom = 'l03_agroprom';
const garbageStart = { level: garbage, x: -73.07, y: -0.68, z: 17.31, yaw: 0 };
const levels = [cordon, garbage, agroprom];

test('an omitted or empty order keeps the default Cordon spawn slots', () => {
  for (const rotation of [createRotation(), createRotation({ levels, order: [] })]) {
    for (const slot of [0, 1, 2]) {
      const decision = rotation.plan({ slot });
      assert.deepEqual(decision, { source: 'default', spawn: cordonSpawn(slot) });
      assert.equal(rotation.commit(decision), false);
    }
  }
});

test('fresh commits cycle through the ordered subset and use server-owned spawn poses', () => {
  const order = [garbage, cordon];
  const starts = { [garbage]: { ...garbageStart, levelVertexId: 115890 } };
  const rotation = createRotation({ levels, order, starts });
  order.reverse();
  starts[garbage].x = 0;
  assert.deepEqual(rotation.order, [garbage, cordon]);
  for (const spawn of [garbageStart, cordonSpawn(1), garbageStart, cordonSpawn(1)]) {
    const decision = rotation.plan({ slot: 1 });
    assert.deepEqual(decision, { source: 'rotation', spawn });
    assert.equal(rotation.commit(decision), true);
  }
});

test('recent resume takes precedence over durable spawn and neither takes a turn', () => {
  const rotation = createRotation({ levels, order: [garbage], starts: { [garbage]: garbageStart } });
  const saved = { level: agroprom, x: 1, y: 2, z: 3, yaw: -1 };
  const resume = { ...cordonSpawn(0), flags: 1 };
  const first = rotation.plan({ slot: 1 });
  const resumed = rotation.plan({ resume, saved, slot: 1 });
  assert.deepEqual(resumed, { source: 'resume', spawn: resume });
  assert.equal(rotation.commit(resumed), false);
  const returning = rotation.plan({ saved, slot: 0 });
  assert.deepEqual(returning, { source: 'saved', spawn: saved });
  assert.equal(rotation.commit(returning), false);
  assert.equal(rotation.commit(first), true);
  assert.deepEqual(rotation.plan({ slot: 0 }).spawn, garbageStart);
});

test('a rejected or abandoned admission leaves the turn available and stale plans cannot consume it', () => {
  const rotation = createRotation({ levels, order: [garbage, cordon], starts: { [garbage]: garbageStart } });
  const abandoned = rotation.plan({ slot: 0 });
  const retry = rotation.plan({ slot: 1 });
  assert.deepEqual(retry, abandoned);
  assert.equal(rotation.commit(retry), true);
  assert.throws(() => rotation.commit(retry), /Unknown or committed/);
  assert.throws(() => rotation.commit(abandoned), /Stale rotation plan/);
  assert.deepEqual(rotation.plan({ slot: 1 }).spawn, cordonSpawn(1));
});

test('rejects invalid configuration and an unavailable restored zone', () => {
  for (const order of ['l01_escape', [cordon, cordon], ['fake_start'], Array(2)])
    assert.throws(() => createRotation({ levels, order }), /rotation order/);
  assert.throws(() => createRotation({ levels: [garbage] }), /include Cordon/);
  assert.throws(() => createRotation({ order: [garbage] }), /not enabled/);
  for (const spawn of [undefined, { ...garbageStart, level: cordon }, { ...garbageStart, yaw: undefined },
    { ...garbageStart, x: Infinity }, { ...garbageStart, yaw: 9 }])
    assert.throws(() => createRotation({ levels, order: [garbage], starts: { [garbage]: spawn } }), /Invalid rotation spawn/);
  const rotation = createRotation();
  assert.throws(() => rotation.plan({ slot: 0, saved: garbageStart }), { code: 'ZONE_UNAVAILABLE' });
  assert.throws(() => rotation.plan({ slot: 0, saved: { ...cordonSpawn(0), z: NaN } }), /Invalid returning spawn/);
});

test('prewarmed rotation keeps the selected worker through ordinary capacity pressure', async () => {
  const darkscape = 'k01_darkscape';
  const opening = [];
  const closed = [];
  const zones = createZones({
    enabled: [...levels, darkscape], maxResident: 3,
    start(level) {
      opening.push(level);
      return { simulation: {}, async stop() { closed.push(level); } };
    },
  });
  const rotation = createRotation({ levels: zones.levels, order: [garbage], starts: { [garbage]: garbageStart } });
  const release = zones.retain(garbage);
  try {
    await zones.ensure(cordon);
    await zones.ensure(garbage);
    await zones.ensure(agroprom);
    await zones.ensure(darkscape);
    const next = rotation.plan({ slot: 0 });
    await zones.ensure(next.spawn.level);
    assert.deepEqual(opening, [cordon, garbage, agroprom, darkscape]);
    assert.deepEqual(closed, [agroprom]);
  } finally {
    release();
    await zones.stop();
  }
});

function configFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-rotation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, config: (text) => writeFileSync(join(root, 'server.cfg'), text) };
}

const workerConfig = 'simulationGame=cordon\ngarbageGame=garbage\n';

test('dedicated CLI config accepts ordered opt-in and rejects unsupported and over-capacity setups', (t) => {
  const { root, config } = configFixture(t);
  config(readFileSync(new URL('../dedicated/server.cfg.example', import.meta.url), 'utf8'));
  assert.deepEqual(loadConfig(root).mapRotation, []);
  config('mapRotation=l01_escape\n');
  assert.deepEqual(loadConfig(root).mapRotation, [cordon]);
  config(workerConfig + 'mapRotation=l02_garbage, l01_escape\nmaxZoneWorkers=2\n');
  assert.deepEqual(loadConfig(root).mapRotation, [garbage, cordon]);
  for (const order of ['l01_escape,', 'l01_escape,l01_escape', 'l03_agroprom', 'fake_start']) {
    config(`mapRotation=${order}\n`);
    assert.throws(() => loadConfig(root), /mapRotation must list distinct/);
  }
  for (const workers of ['', 'simulationGame=one\ngarbageGame=./one\n']) {
    config(workers + 'mapRotation=l02_garbage\n');
    assert.throws(() => loadConfig(root), /requires separate/);
  }
  config(workerConfig + 'mapRotation=l02_garbage\nadditionalMaps=l05_bar\nmaxZoneWorkers=2\n');
  assert.throws(() => loadConfig(root), /maxZoneWorkers of at least 3/);
  config(workerConfig + 'mapRotation=l02_garbage\nadditionalMaps=l05_bar\nmaxZoneWorkers=3\n');
  assert.deepEqual(loadConfig(root).mapRotation, [garbage]);
});

test('the stock Garbage spawn requires matching portal data when configured and rejects obstructed placement', () => {
  const options = { order: [garbage], levels };
  const { spawn } = createStockRotation(options).plan({ slot: 0 });
  assert.deepEqual(spawn, { level: garbage, x: 30.43136, y: 0.48908, z: -326.70212, yaw: 0 });
  assert.throws(() => createStockRotation({ ...options, portals: { routes: [] } }), /Missing verified Garbage rotation arrival/);
  const route = { id: 'esc_space_restrictor_to_garbage_1', from: cordon, to: garbage, arrival: { ...spawn } };
  const portals = { routes: [route] };
  const garbageGeometry = { allows: (from, to) => from.x + 0.25 === to.x };
  assert.deepEqual(createStockRotation({ ...options, portals, garbageGeometry }).plan({ slot: 0 }).spawn, spawn);
  assert.throws(() => createStockRotation({ ...options, garbageGeometry: { allows: () => false } }), /no clear exit/);
  route.arrival.x += 100;
  assert.throws(() => createStockRotation({ ...options, portals }), /disagrees with the stock bootstrap/);
});

async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test('dedicated startup waits for the rotation worker, passes the policy to joins, and releases its hold', { timeout: 10000 }, async (t) => {
  const { root, config } = configFixture(t);
  const port = await freePort();
  const token = 'a'.repeat(64);
  config(workerConfig + `port=${port}\nmapRotation=l02_garbage,l01_escape\n`);
  writeFileSync(join(root, 'accounts.json'), JSON.stringify({ alpha: token, bravo: token, charlie: token }));
  const warm = Promise.withResolvers();
  const started = Promise.withResolvers();
  const holds = [];
  const simulation = { ready: () => true, leave() {} };
  const zones = {
    levels: [cordon, garbage], simulation,
    retain(level) {
      const hold = { level, released: false };
      holds.push(hold);
      return () => { hold.released = true; };
    },
    ensure(level) {
      assert.equal(level, garbage);
      started.resolve();
      return warm.promise;
    },
  };
  const running = run(root, { zones, simulation });
  let app;
  try {
    await Promise.race([started.promise, running]);
    const probe = net.createConnection({ port, host: '127.0.0.1' });
    try {
      await assert.rejects(once(probe, 'connect'), { code: 'ECONNREFUSED' });
    } finally {
      probe.destroy();
    }
    assert.deepEqual(holds, [{ level: garbage, released: false }]);
    warm.resolve(simulation);
    app = await running;

    async function joinAs(id) {
      const result = Promise.withResolvers();
      const session = connect({ port, token, id, build: PLAYTEST }, cordonSpawn(0), (frame) => {
        if (frame.type === 'welcome') result.resolve(frame);
        if (frame.type === 'error') result.reject(Error(frame.code));
      }, result.reject);
      try {
        return await result.promise;
      } finally {
        session.close();
      }
    }
    assert.equal((await joinAs('alpha')).spawn.level, garbage);
    assert.equal((await joinAs('bravo')).spawn.level, cordon);
    while (app.server.stats().online) await delay(10, undefined, { signal: t.signal });
    const restored = await joinAs('bravo');
    assert.equal(restored.restored, true);
    assert.equal(restored.spawn.level, cordon);
    assert.equal((await joinAs('charlie')).spawn.level, garbage);
    assert.equal(holds[0].released, false);
  } finally {
    warm.resolve(simulation);
    await (app ?? await running)?.stop();
  }
  assert.ok(holds.every((hold) => hold.released));
});

test('startup releases the rotation worker if it cannot produce a ready simulation', async (t) => {
  const { root, config } = configFixture(t);
  config(workerConfig + 'mapRotation=l02_garbage\n');
  writeFileSync(join(root, 'accounts.json'), JSON.stringify({ guest: 'b'.repeat(64) }));
  let released = false;
  const simulation = { ready: () => false };
  const zones = {
    levels: [cordon, garbage],
    retain() { return () => { released = true; }; },
    async ensure() { return simulation; },
  };
  await assert.rejects(run(root, { zones, simulation }), /Map rotation worker is unavailable/);
  assert.equal(released, true);
});
