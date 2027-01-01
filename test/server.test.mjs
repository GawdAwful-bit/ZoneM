import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { startServer } from '../src/server.mjs';
import { indexWorld, move, validYaw, PLAYTEST } from '../src/world.mjs';
import { snapshot, decoder } from '../src/replication.mjs';

const accounts = Object.fromEntries(['a', 'b', 'c'].map((id) => [id, randomBytes(32).toString('hex')]));
const pose = { level: 'l01_escape', x: 0, y: 0, z: 0 };
async function serve(t, opts = {}) {
  const server = await startServer({ port: 0, accounts, ...opts });
  t.after(() => server.close());
  return server;
}
async function open(t, server, id, extras = {}) {
  const socket = net.connect(server.port, '127.0.0.1');
  t.after(() => socket.destroy());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  await once(socket, 'connect');
  const send = (msg) => socket.write(JSON.stringify(msg) + '\n');
  if (id) send({ type: 'join', v: 1, id, token: accounts[id], ...pose, ...extras });
  async function next(type) {
    for (let i = 0; i < 60; i++) {
      const line = await lines.next();
      assert.ok(!line.done, 'Connection closed');
      const msg = JSON.parse(line.value);
      if (msg.type === 'state' && type !== 'state') continue;
      assert.equal(msg.type, type, JSON.stringify(msg));
      return msg;
    }
    throw Error('Missing message ' + type);
  }
  async function command(request, action, args) {
    send({ type: 'command', request, action, args });
    const result = await next('result');
    assert.equal(result.request, request);
    return result;
  }
  return { socket, send, next, command };
}

test('the configured nearest peer cap reaches both movement and scene packets', async (t) => {
  const server = await serve(t, { playtest: true, maxVisible: 1 });
  const connect = async id => {
    const client = await open(t, server, id, { build: PLAYTEST });
    await client.next('welcome');
    await client.next('clock');
    return client;
  };
  const a = await connect('a');
  const b = await connect('b');
  const c = await connect('c');
  const report = { type:'scene', inventory:{ hp:1, weapon:'wpn_pm', loaded:7, reserve:16 }, rows:[], actions:[] };
  for (const client of [b, c, a]) {
    client.send(report);
    const { peers } = await client.next('scene');
    if (client === a) assert.deepEqual(peers.map(p => p.id), ['c']);
  }
  const { players } = await a.next('state');
  assert.deepEqual(players.map(p => p.id), ['a', 'c']);
});

test('accounts, protocol, admission limit and disabled modules', { timeout: 5000 }, async (t) => {
  const server = await serve(t, { maxPlayers: 1 });
  for (const [extras, code] of [
    [{ v: 0 }, 'PROTOCOL'],
    [{ token: accounts.b }, 'AUTH'],
    [{ x: null }, 'INVALID_SPAWN'],
  ]) {
    const peer = await open(t, server, 'a', extras);
    assert.equal((await peer.next('error')).code, code);
  }
  const a = await open(t, server, 'a');
  assert.deepEqual((await a.next('welcome')).enabled, []);
  assert.equal((await a.command('1', 'housing.buy', { propertyId: 'test' })).code, 'MODULE_DISABLED');
  for (const [id, code] of [
    ['a', 'ALREADY_ONLINE'],
    ['b', 'FULL'],
  ]) {
    const peer = await open(t, server, id);
    assert.equal((await peer.next('error')).code, code);
  }
});

test('bad frames are contained and fragmented TCP frames reassemble', { timeout: 5000 }, async (t) => {
  const server = await serve(t);
  for (const [line, code] of [
    ['{\n', 'BAD_JSON'],
    ['a'.repeat(4097), 'FRAME_SIZE'],
  ]) {
    const peer = await open(t, server);
    peer.socket.write(line);
    assert.equal((await peer.next('error')).code, code);
  }
  const peer = await open(t, server);
  const line = JSON.stringify({ type: 'join', id: 'b', v: 1, token: accounts.b, ...pose });
  peer.socket.write(line.slice(0, 20));
  peer.socket.write(line.slice(20) + '\n{"type":"ping"}\n');
  await peer.next('welcome');
  await peer.next('pong');
});

test('rejected movement leaves last accepted position intact', { timeout: 5000 }, async (t) => {
  const s = await serve(t);
  const a = await open(t, s, 'a');
  await a.next('welcome');
  a.send({ type: 'move', seq: 1, ...pose, x: 1 });
  for (const [seq, x, code] of [
    [1, 0, 'STALE_SEQUENCE'],
    [2, 900, 'TOO_FAST'],
    [2, null, 'INVALID_POSITION'],
  ]) {
    a.send({ type: 'move', seq, ...pose, x });
    assert.equal((await a.next('error')).code, code);
  }
  const state = await a.next('state');
  assert.equal(state.ack, 1);
  assert.equal(state.players[0].x, 1);
});

test('spatial query handles negative cells, boundaries, visibility and nearest 47', () => {
  const self = { ...pose, id: 'self', x: -1 };
  const poses = [
    self,
    { ...pose, id: 'edge', x: 149 },
    { ...pose, id: 'far', x: 149.001 },
    { ...pose, id: 'above', y: 160 },
    { ...pose, id: 'hidden', level: 'other' },
  ];
  const query = () => indexWorld(poses.map((pose) => ({ pose })))(self).map((p) => p.id);
  assert.deepEqual(query(), ['self', 'edge']);
  for (let i = 60; i >= 1; i--) poses.push({ ...pose, id: String(i), x: -1 - i });
  assert.deepEqual(query(), ['self', ...Array.from({ length: 47 }, (_, i) => String(i + 1))]);
});

test('crowd partition matches a full distance sort, including ties', () => {
  const self = { ...pose, id: 'self' };
  for (const size of [66, 97, 128, 512, 2048]) {
    for (const distribution of [(i) => i / size, (i) => 1 - i / size, () => 0, (i) => (i * 7919) % 113]) {
      const peers = Array.from({ length: size }, (_, i) => ({ ...pose, id: String(i), x: distribution(i) }));
      const actual = indexWorld(peers.map((pose) => ({ pose })))(self);
      peers.sort((a, b) => a.x - b.x || (a.id < b.id ? -1 : 1));
      assert.deepEqual(actual, [self, ...peers.slice(0, 47)]);
    }
  }
});

test('delta stream removes departed peers, recovers on keyframe and ignores skipped sends', () => {
  const session = { ack: 0, delta: true };
  const a = { ...pose, id: 'a' },
    b = { ...pose, id: 'b' };
  const decode = decoder(pose.level);
  assert.deepEqual(decode(snapshot(session, 1, [a, b])).players, [a, b]);
  const delta = snapshot(session, 4, [a]);
  assert.deepEqual(delta.changed, []);
  assert.deepEqual(delta.removed, ['b']);
  assert.deepEqual(decode(delta).players, [a]);
  assert.deepEqual(decode(snapshot(session, 9, [a, { ...b, x: 5 }])).players, [a, { ...b, x: 5 }]);
  assert.equal(snapshot(session, 41, [a]).type, 'state');
});

test('yaw validation, pose identity and delta decoding', () => {
  for (const yaw of [null, '0', NaN, Infinity, Math.PI + 0.01]) assert.equal(validYaw({ yaw }), false);
  for (const yaw of [-Math.PI, Math.PI + 0.0000005, 0]) assert.equal(validYaw({ yaw }), true);
  const player = { pose: { ...pose, id: 'a', yaw: 1 }, ack: 0, credit: 2, movedAt: 0 };
  const original = player.pose;
  assert.equal(move(player, { ...pose, seq: 1 }, 1), undefined);
  assert.equal(player.pose, original);
  assert.equal(move(player, { ...pose, seq: 2, yaw: null }, 2), 'INVALID_YAW');
  assert.equal(player.pose, original);
  const session = { ack: 0, delta: true };
  const decode = decoder(pose.level);
  decode(snapshot(session, 1, [original]));
  assert.equal(move(player, { ...pose, seq: 2, yaw: -1 }, 2), undefined);
  assert.notEqual(player.pose, original);
  const frame = snapshot(session, 2, [player.pose]);
  assert.deepEqual(frame.changed, [['a', 0, 0, 0, -1]]);
  assert.deepEqual(decode(frame).players, [player.pose]);
  assert.deepEqual(snapshot(session, 3, [{ ...pose, id: 'a' }]).changed, [['a', 0, 0, 0]]);
});

test('yaw joins and stationary movement replicate over delta', { timeout: 5000 }, async (t) => {
  const server = await serve(t);
  const bad = await open(t, server, 'a', { yaw: null });
  assert.equal((await bad.next('error')).code, 'INVALID_YAW');
  const a = await open(t, server, 'a', { yaw: 1, delta: true });
  await a.next('welcome');
  const initial = await a.next('state');
  assert.equal(initial.players[0].yaw, 1);
  a.send({ type: 'move', seq: 1, ...pose, yaw: 4 });
  assert.equal((await a.next('error')).code, 'INVALID_YAW');
  a.send({ type: 'move', seq: 1, ...pose, yaw: -1 });
  let frame;
  do {
    frame = await a.next('delta');
  } while (frame.ack !== 1);
  assert.deepEqual(frame.changed, [['a', 0, 0, 0, -1]]);
  a.send({ type: 'move', seq: 2, ...pose });
  do {
    frame = await a.next('delta');
  } while (frame.ack !== 2);
  assert.deepEqual(frame.changed, []);
});

test('persistent, transactional request replay after restart', { timeout: 5000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-test-'));
  const options = { dbPath: join(directory, 'world.sqlite'), enabled: ['missions'] };
  try {
    const s = await serve(t, options);
    const a = await open(t, s, 'a');
    await a.next('welcome');
    const args = { description: 'Check the tunnel', reward: 40 };
    const posted = await a.command('m1', 'missions.post', args);
    assert.equal(posted.data.missionId, 1);
    await s.close();
    const restarted = await serve(t, options);
    const b = await open(t, restarted, 'a');
    await b.next('welcome');
    assert.deepEqual(await b.command('m1', 'missions.post', args), posted);
    assert.equal((await b.command('m1', 'missions.post', { ...args, reward: 41 })).code, 'REQUEST_CONFLICT');
    assert.equal((await b.command('q', 'balance')).data.balance, 960);
    assert.equal((await b.command('q', 'missions.list')).data.missions.length, 1);
    await restarted.close();
    const bare = await serve(t, { ...options, enabled: [] });
    const c = await open(t, bare, 'a');
    await c.next('welcome');
    assert.equal((await c.command('m1', 'missions.post', args)).code, 'MODULE_DISABLED');
    await bare.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('network core separates simultaneous Cordon and Garbage sessions at the same coordinates', { timeout: 5000 }, async (t) => {
  // Only the general network core admits arbitrary levels. The game build still enforces Cordon.
  const server = await serve(t);
  const a = await open(t, server, 'a');
  const b = await open(t, server, 'b', { level: 'l02_garbage' });
  const c = await open(t, server, 'c', { level: 'l02_garbage' });
  for (const peer of [a,b,c]) await peer.next('welcome');
  assert.equal(server.stats().online, 3);
  const frame = await c.next('state');
  assert.deepEqual(frame.players.map(p=>p.id).sort(), ['b','c']);
  assert.ok(frame.players.every(p=>p.level==='l02_garbage'));
  let cordon;
  do { cordon = await a.next('state'); } while (cordon.tick < frame.tick);
  assert.deepEqual(cordon.players.map(p=>p.id), ['a']);
});
