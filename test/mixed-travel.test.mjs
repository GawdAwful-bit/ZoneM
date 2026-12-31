import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { planMixedSoak } from '../harness/mixed-soak.mjs';
import { checkpointMixedTravel, mixedTravelItinerary, planMixedTravel } from '../harness/mixed-travel.mjs';
import { startNetworkProxy } from '../harness/network-proxy.mjs';
import { createClearance } from '../src/clearance.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { openWorld } from '../src/persistence.mjs';
import { loadPortals } from '../src/portals.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';

const [garbage, cordon] = mixedTravelItinerary;
const host = '127.0.0.1';
const full = planMixedSoak(32);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

test('plans all 32 checkpoints and rejects a blocked lane or an unrelated portal pair', () => {
  const tour = planMixedTravel(full);
  assert.deepEqual(tour.zoneLevels, ['l02_garbage', 'l01_escape']);
  assert.deepEqual(tour.poses.slice(0, 2).map(({ x, y, z }) => [x, y, z]), [[28.68, 16.52, 680], [28.68, 16.52, 677.5]]);
  assert.equal(new Set(tour.poses.map(({ x, y, z }) => [x, y, z].join(','))).size, 32);
  assert.ok(tour.maxPeerDistance <= 10 && tour.maxReturnDistance <= 10);
  assert.throws(() => planMixedTravel({ ...full, humanIds: ['alpha', 'SOAK-01'] }), /distinct/);
  assert.throws(() => planMixedTravel(full, { portals: { destination() {}, enteringChanger() {}, routes: [] } }), /verified reciprocal/);
  const world = { checkpoint: () => assert.fail('blocked positions must leave the world untouched') };
  assert.throws(() => checkpointMixedTravel(world, full, { geometry: { [cordon]: { allowsMovement: () => false } } }), /Blocked mixed travel/);
});

test('checkpoints a new cohort atomically and preserves existing characters on refusal', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const world = openWorld(db);
    const tour = checkpointMixedTravel(world, full);
    const prior = world.character('alpha');
    assert.equal(prior.spawn.z, 680);
    assert.throws(() => checkpointMixedTravel(world, full), /unseeded checkpoint for alpha/);
    assert.deepEqual(world.character('alpha'), prior);
    assert.equal(db.prepare('SELECT count(*) AS n FROM characters').get().n, tour.poses.length);
  } finally { db.close(); }
});

test('32 TLS clients join the checkpoints, move, and see a bot make two same-session round trips', { timeout: 10000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-mixed-travel-'));
  let server, relay, zones;
  const clients = [];
  t.after(async () => {
    for (const { session } of clients) session.close();
    await relay?.close();
    await server?.close();
    await zones?.stop();
    rmSync(directory, { recursive: true, force: true });
  });
  const dbPath = join(directory, 'world.sqlite');
  const db = new DatabaseSync(dbPath);
  let tour, characters;
  try {
    const world = openWorld(db);
    tour = checkpointMixedTravel(world, full);
    characters = tour.poses.map(({ id }) => world.character(id).id);
  } finally { db.close(); }
  const starts = [];
  zones = createZones({ async start(level) {
    starts.push(level);
    if (level === garbage) await sleep(100);
    return { simulation: { view: () => [], collect: () => [], leave() {}, ready: () => true }, stop: async () => {} };
  } });
  await zones.ensure(cordon);
  const accounts = Object.fromEntries(tour.poses.map(({ id }) => [id, randomBytes(32).toString('hex')]));
  const transport = createCertificate(host);
  server = await startServer({ host, port: 0, playtest: true, transport, accounts, dbPath, zones,
    maxPlayers: 32, visibilityRadius: 20 });
  relay = await startNetworkProxy({ targetPort: server.port, maxConnections: 32, latencyMs: 8 });
  let failure;
  for (const { id } of tour.poses) {
    const record = { id, welcomes: 0, trips: 0 };
    record.session = connect({ host, port: relay.port, id, token: accounts[id], caPem: transport.cert,
      build: PLAYTEST, liveWorld: true }, cordonSpawn(0), (message) => {
      if (message.type === 'error' || message.type === 'correction') throw Error(`Unexpected server response for ${id}`);
      if (message.type === 'welcome') { record.welcome = message; record.welcomes++; }
      if (message.type === 'state') record.state = message;
      if (message.type === 'zone') {
        assert.equal(message.accepted, true);
        record.zone = message;
        record.state = undefined;
        record.trips++;
      }
    }, (error) => { failure ??= error; });
    clients.push(record);
  }
  async function until(predicate, label) {
    const deadline = performance.now() + 2600;
    while (!predicate()) {
      if (failure) throw failure;
      if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}`);
      await sleep(10, undefined, { signal: t.signal });
    }
    if (failure) throw failure;
  }
  const [alpha, bravo, traveller] = clients;
  const sees = (client, id) => client.state?.players.some((pose) => pose.id === id);
  await until(() => clients.every(({ state }) => state?.players.length === 32), 'a full Cordon view');
  for (const [index, client] of clients.entries()) {
    const { id: _id, ...pose } = tour.poses[index];
    assert.deepEqual(client.welcome.spawn, pose);
    assert.equal(client.welcome.characterId, characters[index]);
    assert.equal(client.welcome.restored, true);
    client.session.send({ type: 'move', seq: 1, ...pose, x: pose.x + (index % 2 ? -0.055 : 0.055), flags: 0 });
  }
  await until(() => clients.every(({ state }) => state?.ack === 1), 'accepted movement from all 32 checkpoints');
  for (const level of [...tour.zoneLevels, ...tour.zoneLevels]) {
    const trips = traveller.trips;
    traveller.session.send({ type: 'travel', level });
    await until(() => traveller.trips === trips + 1 &&
      traveller.state?.players.some(({ id, level: current }) => id === traveller.id && current === level) &&
      [alpha, bravo].every((client) => sees(client, traveller.id) === (level === cordon)), `views after transfer to ${level}`);
    assert.deepEqual(traveller.zone.spawn, { ...tour.arrivals[level], id: traveller.id, flags: 0 });
    const spawn = traveller.zone.spawn;
    traveller.session.send({ type: 'move', seq: 1, ...spawn, x: spawn.x + 0.055, flags: 0 });
    await until(() => traveller.state?.ack === 1, `accepted movement on ${level}`);
  }
  assert.deepEqual(starts, [cordon, garbage]);
  assert.ok(clients.every(({ welcomes }) => welcomes === 1));
  assert.equal(server.stats().rejected, 0);
  assert.equal(server.stats().online, 32);
});

const portalRoot = process.env.ZONEM_MIXED_TRAVEL_PORTALS;
const geometryRoot = process.env.ZONEM_MIXED_TRAVEL_GEOMETRY;
test('validates every lane and both arrivals against a pinned stock catalogue and maps', { skip: !portalRoot && !geometryRoot }, () => {
  assert.ok(portalRoot && geometryRoot, 'Set both stock input directories');
  const portals = loadPortals({ levels: [cordon, garbage], spawnPath: join(portalRoot, 'spawns', 'all.spawn'),
    sectionsPath: join(portalRoot, 'configs', 'sr_teleport_sections.ltx') });
  const geometry = Object.fromEntries([cordon, garbage].map((level) => [level,
    loadGeometry(join(geometryRoot, level), level, { createPlayerMoveCheck(mesh, name, options) {
      const { sweep } = createClearance(mesh, name, options);
      return (...args) => sweep(...args).clear;
    } })]));
  const tour = planMixedTravel(full, { portals, geometry });
  const fallback = planMixedTravel(full);
  assert.equal(tour.poses.length, 32);
  assert.equal(tour.arrivals[garbage].gameVertexId, 764);
  assert.equal(tour.arrivals[cordon].gameVertexId, 369);
  assert.ok(distance(tour.arrivals[cordon], fallback.arrivals[cordon]) < 0.01);
  assert.notEqual(tour.arrivals[cordon].yaw, fallback.arrivals[cordon].yaw);
});
