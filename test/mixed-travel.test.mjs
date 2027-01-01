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
const extended = planMixedSoak(48, undefined, { allow48Connections: true });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const admissionTimeoutMs = 7000;
const viewTimeoutMs = 2600;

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
    const tour = checkpointMixedTravel(world, extended);
    const prior = world.character('alpha');
    assert.equal(prior.spawn.z, 680);
    assert.throws(() => checkpointMixedTravel(world, extended), /unseeded checkpoint for alpha/);
    assert.deepEqual(world.character('alpha'), prior);
    assert.equal(db.prepare('SELECT count(*) AS n FROM characters').get().n, tour.poses.length);
  } finally { db.close(); }
});

test('adds 16 clear lanes only for the 48-player opt-in and preserves the original checkpoints', () => {
  const oldTour = planMixedTravel(full);
  const tour = planMixedTravel(extended);
  assert.equal(tour.poses.length, 48);
  assert.deepEqual(tour.poses.slice(0, 32), oldTour.poses);
  assert.deepEqual(tour.arrivals, oldTour.arrivals);
  assert.ok(tour.maxPeerDistance <= 10 && tour.maxReturnDistance <= 10);
  for (const [offset, pose] of tour.poses.slice(32).entries()) {
    for (const peer of [...tour.poses.slice(0, 32 + offset), tour.arrivals[cordon]]) {
      const xGap = Math.max(0, Math.abs(pose.x - peer.x) - 0.46);
      assert.ok(Math.hypot(xGap, pose.z - peer.z) >= 0.60, `${pose.id} must clear ${peer.id ?? 'the arrival'}`);
    }
  }
  assert.throws(() => planMixedTravel({ ...extended, relayOptions: { maxConnections: 48 } }), /opt-in/);
  assert.throws(() => planMixedTravel({ ...extended, relayOptions: { ...extended.relayOptions, maxConnections: 32 } }), /opt-in/);
  assert.throws(() => planMixedTravel({ ...full, relayOptions: extended.relayOptions }), /opt-in/);
  const missingNode = { allowsMovement: () => true, nearestNode: ({ x }) => x === tour.arrivals[garbage].x };
  assert.throws(() => planMixedTravel(extended, { geometry: { [garbage]: missingNode } }), /Missing nearby stock floor node/);
});

for (const mixed of [full, extended]) {
  test(`${mixed.totalPlayers} TLS clients join the checkpoints, move, and see a bot make two same-session round trips`,
    { timeout: 20000 }, (t) => testRoundTrips(t, mixed));
}

test('delayed TLS admission gets a separate deadline from the full Cordon view', { timeout: 12000 }, async (t) => {
  const { admissionMs, clients, server } = await joinCordon(t, planMixedSoak(8), 800);
  assert.ok(admissionMs > viewTimeoutMs, `Expected the delayed admission to exceed ${viewTimeoutMs} ms, got ${admissionMs} ms`);
  assert.ok(clients.every(({ welcomes }) => welcomes === 1));
  assert.equal(server.stats().online, 8);
  assert.equal(server.stats().rejected, 0);
});

async function joinCordon(t, mixed, latencyMs = 8) {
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
    tour = checkpointMixedTravel(world, mixed);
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
    maxPlayers: mixed.totalPlayers, visibilityRadius: 20 });
  relay = await startNetworkProxy({ targetPort: server.port, ...mixed.relayOptions, latencyMs });
  const expectedIds = new Set(tour.poses.map(({ id }) => id));
  function hasFullView({ state }) {
    if (state?.players.length !== expectedIds.size) return false;
    const cordonIds = new Set(state.players.filter(({ level }) => level === cordon).map(({ id }) => id));
    return [...expectedIds].every(id => cordonIds.has(id));
  }
  function progress() {
    const { online, rejected, tick } = server.stats();
    const welcomed = clients.filter(({ welcome }) => welcome).length;
    const views = clients.filter(hasFullView).length;
    const lagging = clients.filter(client => !client.welcome || !hasFullView(client)).slice(0, 4)
      .map(({ id, welcome, state }) => `${id}[welcome=${Boolean(welcome)}, peers=${state?.players.length ?? 0}, tick=${state?.tick ?? '-'}]`);
    return `welcomes=${welcomed}/${clients.length}, full views=${views}/${clients.length}, online=${online}, rejected=${rejected}, server tick=${tick}` +
      (lagging.length ? `, waiting on ${lagging.join(', ')}` : '');
  }
  let failure;
  const admissionStarted = performance.now();
  for (const { id } of tour.poses) {
    const record = { id, welcomes: 0, trips: 0 };
    record.session = connect({ host, port: relay.port, id, token: accounts[id], caPem: transport.cert,
      build: PLAYTEST, liveWorld: true }, cordonSpawn(0), (message) => {
      if (message.type === 'error' || message.type === 'correction')
        throw Error(`Unexpected server ${message.type}${message.code ? ` (${message.code})` : ''}`);
      if (message.type === 'welcome') { record.welcome = message; record.welcomes++; }
      if (message.type === 'state') record.state = message;
      if (message.type === 'zone') {
        assert.equal(message.accepted, true);
        record.zone = message;
        record.state = undefined;
        record.trips++;
      }
    }, (error) => { failure ??= Error(`Mixed travel client ${id} failed`, { cause: error }); });
    clients.push(record);
  }
  async function until(predicate, label, deadline = performance.now() + viewTimeoutMs) {
    while (!predicate()) {
      if (failure) throw failure;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw Error(`Timed out waiting for ${label} (${progress()})`);
      await sleep(Math.min(10, remaining), undefined, { signal: t.signal });
    }
    if (failure) throw failure;
  }
  await until(() => clients.every(({ welcome }) => welcome), 'TLS checkpoint admission', admissionStarted + admissionTimeoutMs);
  const admissionMs = Math.round(performance.now() - admissionStarted);
  for (const [index, client] of clients.entries()) {
    const { id: _id, ...pose } = tour.poses[index];
    assert.deepEqual(client.welcome.spawn, pose);
    assert.equal(client.welcome.characterId, characters[index]);
    assert.equal(client.welcome.restored, true);
  }
  await until(() => clients.every(hasFullView), 'a full Cordon view');
  return { admissionMs, clients, server, starts, tour, until };
}

async function testRoundTrips(t, mixed) {
  const { clients, server, starts, tour, until } = await joinCordon(t, mixed);
  const [alpha, bravo] = clients;
  const traveller = mixed.relayOptions.allow48Connections ? clients.at(-1) : clients[2];
  const sees = (client, id) => client.state?.players.some((pose) => pose.id === id);
  for (const [index, client] of clients.entries()) {
    const { id: _id, ...pose } = tour.poses[index];
    client.session.send({ type: 'move', seq: 1, ...pose, x: pose.x + (index % 2 ? -0.055 : 0.055), flags: 0 });
  }
  await until(() => clients.every(({ state }) => state?.ack === 1), 'accepted movement from all checkpoints');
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
  assert.equal(server.stats().online, mixed.totalPlayers);
}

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
  const tour = planMixedTravel(extended, { portals, geometry });
  const fallback = planMixedTravel(extended);
  assert.equal(tour.poses.length, 48);
  assert.equal(tour.arrivals[garbage].gameVertexId, 764);
  assert.equal(tour.arrivals[cordon].gameVertexId, 369);
  assert.ok(distance(tour.arrivals[cordon], fallback.arrivals[cordon]) < 0.01);
  assert.notEqual(tour.arrivals[cordon].yaw, fallback.arrivals[cordon].yaw);
});
