import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../src/server.mjs';
import { PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const accounts = Object.fromEntries(['scout', 'guide'].map((id) => [id, randomBytes(32).toString('hex')]));
const encode = (frame) => JSON.stringify(frame) + '\n';
const joinFrame = (id) => ({
  type: 'join', v: 1, id, token: accounts[id], build: PLAYTEST,
  level: 'l01_escape', x: 0, y: 0, z: 0, yaw: 0,
});
const sceneFrame = (fields = {}) => ({
  type: 'scene', inventory: { hp: 1, weapon: 'wpn_pm', loaded: 8, reserve: 16 }, actions: [], ...fields,
});

async function fixture(t, options = {}) {
  const server = await startServer({ ...options, host, port: 0, dbPath: ':memory:', accounts });
  const sockets = new Set();
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await server.close();
  });

  function dial() {
    const socket = net.connect({ host, port: server.port });
    const connected = once(socket, 'connect');
    // The TCP limit can close a connection before 'connect' on some platforms.
    // Await connected for normal peers and closed for the overflow peer.
    connected.catch(() => {});
    socket.on('error', () => {});
    const closed = new Promise((resolve) => socket.once('close', () => {
      sockets.delete(socket);
      resolve();
    }));
    sockets.add(socket);
    return { socket, connected, closed };
  }

  async function peer(id) {
    const connection = dial();
    const { socket } = connection;
    const lines = createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
    await connection.connected;
    const send = (frame) => socket.write(encode(frame));
    if (id) send(joinFrame(id));
    return {
      ...connection,
      send,
      async next(...types) {
        for (;;) {
          const line = await lines.next();
          assert.equal(line.done, false, `Connection closed before ${types.join(' or ')}`);
          const frame = JSON.parse(line.value);
          if (types.includes(frame.type)) return frame;
          if (!['state', 'clock'].includes(frame.type)) assert.fail(`Expected ${types.join(' or ')}, got ${line.value}`);
        }
      },
    };
  }
  return { server, dial, peer };
}

async function waitForOnline(server, expected) {
  const deadline = performance.now() + 2000;
  while (server.stats().online !== expected && performance.now() < deadline) await delay(10);
  assert.equal(server.stats().online, expected);
}

async function rejected(peer, code) {
  assert.deepEqual(await peer.next('error'), { type: 'error', code });
  await peer.closed;
}

test('TCP admission and player slots recover after disconnects', { timeout: 8000 }, async (t) => {
  const { server, dial, peer } = await fixture(t, { maxPlayers: 1 });
  const scout = await peer('scout');
  await scout.next('welcome');
  await rejected(await peer('scout'), 'ALREADY_ONLINE');
  await rejected(await peer('guide'), 'FULL');

  // A single admitted player plus 64 unauthenticated sockets reaches the listener cap.
  const idle = [];
  for (let i = 0; i < 64; i++) {
    const connection = dial();
    idle.push(connection);
    await connection.connected;
  }
  const extra = dial();
  extra.socket.resume();
  await extra.closed;
  assert.ok(idle.every(({ socket }) => !socket.destroyed));
  assert.equal(server.stats().online, 1);
  scout.send({ type: 'ping' });
  await scout.next('pong');

  for (const connection of [scout, ...idle]) connection.socket.destroy();
  await Promise.all([scout, ...idle].map(({ closed }) => closed));
  await waitForOnline(server, 0);
  const guide = await peer('guide');
  assert.equal((await guide.next('welcome')).id, 'guide');
  assert.equal(server.stats().peakPlayers, 1);
});

test('invalid frames disconnect the sender while malformed commands leave no state change', { timeout: 5000 }, async (t) => {
  const { server, peer } = await fixture(t, { enabled: ['missions'] });
  for (const [line, code] of [
    ['null\n', 'BAD_FRAME'], ['[]\n', 'BAD_FRAME'], ['{"type":\n', 'BAD_JSON'],
    [encode({ type: 'status', v: 1, note: 'x'.repeat(4096) }), 'FRAME_SIZE'],
  ]) {
    const bad = await peer();
    bad.socket.write(line);
    await rejected(bad, code);
  }

  const scout = await peer('scout');
  await scout.next('welcome');
  for (const invalid of [
    { request: 'bad key', action: 'balance' }, { request: 'x'.repeat(65), action: 'balance' },
    { request: 'read', action: 'Balance' }, { request: 'read', action: 'missions.post', args: [] },
    { request: 'read', action: 'missions.post', args: null },
  ]) {
    scout.send({ type: 'command', ...invalid });
    const result = await scout.next('result');
    assert.equal(result.code, 'INVALID_COMMAND');
    assert.equal(result.request, invalid.request);
  }
  scout.send({ type: 'command', request: 'read', action: 'balance' });
  assert.deepEqual((await scout.next('result')).data, { balance: 1000 });
  scout.send({ type: 'command', request: 'list', action: 'missions.list' });
  assert.deepEqual((await scout.next('result')).data.missions, []);
  assert.equal(server.stats().online, 1);
});

test('a bounded command burst trips the sender limit and frees its session', { timeout: 5000 }, async (t) => {
  const { server, peer } = await fixture(t, { maxPlayers: 2, enabled: ['missions'] });
  const scout = await peer('scout');
  const guide = await peer('guide');
  await scout.next('welcome');
  await guide.next('welcome');

  const commands = Array.from({ length: 24 }, (_, i) => encode({ type: 'command', request: `read${i}`, action: 'balance' }));
  scout.socket.write(commands.join(''));
  let replies = 0;
  for (;;) {
    const frame = await scout.next('result', 'error');
    if (frame.type === 'error') {
      assert.equal(frame.code, 'OVERLOADED');
      break;
    }
    assert.equal(frame.request, `read${replies++}`);
    assert.deepEqual(frame.data, { balance: 1000 });
  }
  assert.ok(replies > 0 && replies < commands.length);
  await scout.closed;
  await waitForOnline(server, 1);
  guide.send({ type: 'ping' });
  await guide.next('pong');
  const resumed = await peer('scout');
  assert.equal((await resumed.next('welcome')).id, 'scout');
});

test('a paused reader does not stall an active peer and receives updates after resuming', { timeout: 5000 }, async (t) => {
  const { server, peer } = await fixture(t, { maxPlayers: 2 });
  const slow = await peer('scout');
  const active = await peer('guide');
  await slow.next('welcome');
  await active.next('welcome');
  const before = await slow.next('state');
  slow.socket.pause();

  const first = await active.next('state');
  let next;
  do {
    active.send({ type: 'ping' });
    assert.ok((await active.next('pong')).tick >= first.tick);
    next = await active.next('state');
  } while (next.tick < first.tick + 5);
  assert.equal(server.stats().online, 2);

  slow.socket.resume();
  let resumed;
  do { resumed = await slow.next('state'); } while (resumed.tick < next.tick);
  assert.ok(resumed.tick > before.tick);
  assert.deepEqual(resumed.players.map(({ id }) => id).sort(), ['guide', 'scout']);
});

test('an unfinished handshake expires while another client can still join', { timeout: 9000 }, async (t) => {
  const { server, peer } = await fixture(t);
  const slow = await peer();
  const started = performance.now();
  slow.socket.write('{"type":"join"');
  const scout = await peer('scout');
  await scout.next('welcome');
  await slow.closed;
  assert.ok(performance.now() - started >= 4500, 'The partial handshake should wait for the deadline');
  scout.send({ type: 'ping' });
  await scout.next('pong');
  assert.equal(server.stats().online, 1);
});

test('malformed receipt batches disconnect without consuming grants, and repeated IDs are idempotent', { timeout: 6000 }, async (t) => {
  const item = { id: randomUUID(), section: 'wpn_pm', count: 1, condition: 0.5, ammo: 3 };
  const { server, peer } = await fixture(t, {
    playtest: true,
    simulation: {
      loot: (_pose, _action, _now, _geometry, confirm) => confirm(item),
      view: () => [], collect: () => [], leave: () => {},
    },
  });
  let scout = await peer('scout');
  const initial = await scout.next('welcome');
  scout.send(sceneFrame({ actions: [{ type: 'loot', seq: 1, id: 'test-npc', count: 0 }] }));
  assert.deepEqual((await scout.next('scene')).rewards, [item]);

  for (const received of [null, item.id, { id: item.id }, [item.id, 'invalid'], Array(33).fill(item.id)]) {
    scout.send(sceneFrame({ received }));
    await rejected(scout, 'INVALID_RECEIPT');
    await waitForOnline(server, 0);
    scout = await peer('scout');
    const greeting = await scout.next('welcome');
    assert.equal(greeting.characterId, initial.characterId);
    assert.equal(greeting.worldId, initial.worldId);
    scout.send(sceneFrame());
    assert.deepEqual((await scout.next('scene')).rewards, [item]);
  }

  const guide = await peer('guide');
  await guide.next('welcome');
  guide.send(sceneFrame({ received: [item.id, item.id] }));
  assert.deepEqual((await guide.next('scene')).rewards, []);
  scout.send(sceneFrame());
  assert.deepEqual((await scout.next('scene')).rewards, [item]);
  for (const received of [Array(32).fill(item.id), [item.id, item.id]]) {
    scout.send(sceneFrame({ received }));
    assert.deepEqual((await scout.next('scene')).rewards, []);
  }
});

test('new game loads owned inventory and down state from the server, even with no local receipts', {timeout:8000},async t=>{
  const items=Array.from({length:10},()=>({id:randomUUID(),section:'ammo_12x70_buck',count:1,condition:1,ammo:3}));
  const {peer,server}=await fixture(t,{playtest:true,simulation:{
    view:()=>[],leave(){},collect:()=>[],loot(_pose,_action,_now,_geometry,confirm){for(const item of items) confirm(item);}
  }});
  const scout=await peer();
  scout.send({...joinFrame('scout'),liveWorld:true});
  const first=await scout.next('welcome');
  scout.send(sceneFrame({actions:[{type:'loot',seq:1,id:'body',count:0}]}));
  const batch=(await scout.next('scene')).rewards;
  assert.equal(batch.length,8);
  scout.send(sceneFrame({received:batch.map(i=>i.id)}));
  const tail=(await scout.next('scene')).rewards;
  assert.equal(tail.length,2);
  scout.send(sceneFrame({inventory:{hp:0.05,weapon:'-',reserve:0,loaded:0},
    received:tail.map(i=>i.id),actions:[{seq:2,type:'down',id:'actor',count:0}]}));
  const down=await scout.next('scene');
  assert.equal(down.down,true);
  assert.deepEqual(down.rewards,[]);
  scout.socket.destroy();
  await waitForOnline(server,0);
  const other=await peer();
  other.send({...joinFrame('guide'),liveWorld:true});
  assert.equal((await other.next('welcome')).vitals,undefined);
  other.send(sceneFrame());
  assert.deepEqual((await other.next('scene')).rewards,[]);
  const returning=await peer();
  returning.send({...joinFrame('scout'),liveWorld:true,run:randomUUID(),hp:1,items:[{section:'wpn_pm'}]});
  const welcome=await returning.next('welcome');
  assert.equal(welcome.characterId,first.characterId);
  assert.deepEqual(welcome.vitals,{hp:0.05,down:true});
  returning.send(sceneFrame({restored:true}));
  const restored=await returning.next('scene');
  assert.equal(restored.down,true);
  assert.deepEqual(restored.rewards,batch);
  returning.send(sceneFrame({received:batch.map(i=>i.id)}));
  assert.deepEqual((await returning.next('scene')).rewards,tail);
});

test('rotation advances only for admitted fresh characters and resumes a saved map',async t=>{
  const {createRotation}=await import('../src/rotation.mjs');
  const levels=['l01_escape','l02_garbage'];
  const garbage={level:levels[1],x:1,y:2,z:3,yaw:0};
  const rotation=createRotation({levels,order:[levels[1],levels[0]],starts:{l02_garbage:garbage}});
  const zones={levels,ensure:async()=>{}};
  const {server,peer}=await fixture(t,{playtest:true,zones,rotation});
  const scout=await peer('scout');
  assert.deepEqual((await scout.next('welcome')).spawn,garbage);
  scout.socket.destroy();
  await waitForOnline(server,0);
  const returning=await peer('scout');
  const again=await returning.next('welcome');
  assert.equal(again.restored,true);
  assert.equal(again.spawn.level,levels[1]);
  const other=await peer('guide');
  assert.equal((await other.next('welcome')).spawn.level,levels[0]);
});
