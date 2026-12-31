import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openStoryWorld } from '../src/migration.mjs';
import { startServer } from '../src/server.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { openStore } from '../src/store.mjs';
import { destination } from '../src/travel.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape', garbage = 'l02_garbage';
const account = 'traveler', token = 'a'.repeat(64);
const section = 'esc_2_12_stalker_wolf', key = 'story:s:' + section;
const start = { level: cordon, x: 27.48445, y: 16.519125, z: 681.51361, yaw: Math.PI };
const end = destination(start, garbage);
const owns = (frame, id) => frame.rows.some(row => row.id === id);
const readCommand = (dir) => {
  try { return readFileSync(join(dir, 'commands.txt'), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
};

async function until(poll, label, timeout = 2200) {
  const until = performance.now() + timeout;
  do {
    const value = await poll();
    if (value) return value;
    await delay(20);
  } while (performance.now() < until);
  assert.fail('Timed out waiting for ' + label);
}

function packetFeed(dir, pose) {
  let seq = 0;
  return (mark, hp = 1, contested = false) => {
    const z = pose.z + Math.cos(pose.yaw) * 2;
    const frame = [
      String(++seq), `n wolf ${pose.x} ${pose.y} ${z} 0 ${hp} s ${section} actors/model - story=-:${section}`,
      `n ${mark} ${pose.x + 1} ${pose.y} ${pose.z} 0 0 s stalker actors/model wolf`,
      ...(contested ? [`n clone ${pose.x + 1} ${pose.y} ${z} 0 1 s ${section} actors/model - story=-:${section}`] : []),
      'END', '',
    ].join('\n');
    writeFileSync(join(dir, 'frame.tmp'), frame);
    renameSync(join(dir, 'frame.tmp'), join(dir, 'population-out.txt'));
  };
}

function client(port) {
  const socket = createConnection(port, '127.0.0.1');
  const input = createInterface({ input: socket });
  const inbox = [];
  input.on('line', line => inbox.push(JSON.parse(line)));
  socket.on('error', () => socket.destroy());
  let sceneSeq = 0;
  const send = (m) => socket.write(JSON.stringify(m) + '\n');
  const next = (type) => until(() => {
    const index = inbox.findIndex(frame => frame.type === type || frame.type === 'error');
    if (index === -1) return;
    const [frame] = inbox.splice(index, 1);
    assert.notEqual(frame.type, 'error', frame.code);
    return frame;
  }, type);
  return {
    close: () => socket.destroy(), send, next,
    scene(loaded = 8, actions = []) {
      send({ type: 'scene', seq: ++sceneSeq, inventory: { weapon: 'wpn_pm', loaded, reserve: 32, hp: 1 }, actions });
      return next('scene');
    },
  };
}

function shot(pose, seq, count) {
  const ray = [pose.x, pose.y + 1.5, pose.z, -Math.sin(pose.yaw), 0, Math.cos(pose.yaw)];
  return { type: 'shot', id: 'wpn_pm', seq, count, ray };
}

test('authenticated scene traffic fences stale story authority across competing workers and travel', {
  timeout: 12000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'zonem-live-migration-'));
  const dbPath = join(root, 'world.sqlite');
  const characterId = randomUUID();
  const store = openStore(dbPath, [], true);
  const worldId = store.world.worldId;
  store.world.checkpoint([{ pose: { ...start, id: account }, characterId }]);
  store.close();
  const story = openStoryWorld(dbPath);
  const registry = story.registry;
  const dirs = { [cordon]: join(root, 'cordon'), [garbage]: join(root, 'garbage') };
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const feedSource = packetFeed(dirs[cordon], start);
  const feedTarget = packetFeed(dirs[garbage], end);
  const zones = createZones({ enabled: [cordon, garbage], maxResident: 2, start(level) {
    const sim = connectSimulation(dirs[level], level, { registry });
    return { simulation: sim, stop: () => sim.close() };
  } });
  let server, peer;
  try {
    const source = await zones.ensure(cordon);
    const target = await zones.ensure(garbage);
    feedSource('source_mark');
    feedTarget('target_mark');
    await until(zones.simulation.ready, 'both synthetic worker publications');
    server = await startServer({ port: 0, accounts: { [account]: token }, dbPath, playtest: true, zones });
    peer = client(server.port);
    peer.send({ type: 'join', v: 1, build: PLAYTEST, id: account, token, ...start });
    const welcome = await peer.next('welcome');
    assert.equal(welcome.characterId, characterId);
    assert.equal(welcome.worldId, worldId);
    assert.equal(welcome.restored, true);
    assert.equal(welcome.spawn.level, cordon);

    const original = await peer.scene();
    assert.ok(owns(original, 'wolf'));
    assert.ok(owns(original, 'source_mark'));
    assert.ok(!owns(original, 'target_mark'));
    const wolf = original.rows.find(row => row.id === 'wolf');
    for (const field of ['storyKey', 'scriptStoryId', 'nativeStoryId', 'migrationRevision'])
      assert.equal(Object.hasOwn(wolf, field), false);

    // A native shot intent arrives while the source is authoritative, before ammo confirms it.
    assert.equal((await peer.scene(8, [shot(start, 1, 8)])).ack, 1);
    const outward = registry.beginTransfer(source.workerHandle, key, 1, garbage);
    const fenced = await peer.scene();
    assert.ok(!owns(fenced, 'wolf'));
    assert.equal(fenced.rows.find(row => row.id === 'source_mark').target, '-');
    assert.equal(registry.commitTransfer(target.workerHandle, outward.id), true);
    feedTarget('target_owned');
    await until(() => target.view({ ...end, id: account }, performance.now()).some(row => row.id === 'wolf'),
      'new destination authority');

    const returning = registry.beginTransfer(target.workerHandle, key, 2, cordon);
    assert.equal(registry.commitTransfer(source.workerHandle, returning.id), true);
    assert.ok(!owns(await peer.scene(), 'wolf'), 'pre-transfer publication must stay fenced on return');
    feedSource('source_new');
    await until(async () => owns(await peer.scene(), 'wolf'), 'fresh source revision');
    // An ammo observation must not grant the old intent the replacement authority.
    await peer.scene(7);
    await delay(110);
    assert.equal(readCommand(dirs[cordon]), '', 'stale delayed intent dispatched a hit');

    // A contested native frame can withdraw a story actor without changing
    // its map owner. A clean frame with the same worker ID must retire old contacts too.
    await peer.scene(7, [shot(start, 2, 7)]);
    feedSource('source_contested', 1, true);
    const contested = await until(async () => {
      const frame = await peer.scene(7);
      if (owns(frame, 'source_contested')) return frame;
    }, 'contested native frame');
    assert.ok(!owns(contested, 'wolf') && !owns(contested, 'clone'));
    feedSource('source_resolved');
    await until(async () => owns(await peer.scene(7), 'wolf'), 'resolution of the conflicting publication');
    await peer.scene(6);
    await delay(110);
    assert.equal(readCommand(dirs[cordon]), '', 'withdrawn contact revived after same-ID reappearance');

    await peer.scene(5, [shot(start, 3, 6)]);
    await until(() => readCommand(dirs[cordon]).startsWith('1 hit wolf '), 'fresh source shot');
    await peer.scene(4, [shot(start, 4, 5)]); // Queued behind hit 1.
    const departure = registry.beginTransfer(source.workerHandle, key, 4, garbage);
    assert.equal(registry.commitTransfer(target.workerHandle, departure.id), true);
    writeFileSync(join(dirs[cordon], 'results.txt'), '1 hit\n');
    feedTarget('target_new');
    assert.ok(!owns(await peer.scene(4), 'wolf'));
    await delay(110);
    assert.ok(readCommand(dirs[cordon]).startsWith('1 hit wolf '), 'queued source hit survived ownership loss');

    peer.send({ type: 'travel', level: garbage });
    const zone = await peer.next('zone');
    assert.equal(zone.accepted, true);
    assert.equal(zone.spawn.level, garbage);
    const arriving = await until(async () => {
      const frame = await peer.scene();
      if (owns(frame, 'target_new') && owns(frame, 'wolf')) return frame;
    }, 'authenticated destination scene');
    assert.ok(!owns(arriving, 'source_new'));
    await peer.scene(7, [shot(end, 5, 8)]);
    await until(() => readCommand(dirs[garbage]).startsWith('1 hit wolf '), 'new destination hit');
    assert.deepEqual(registry.inspect(key), { key, owner: garbage, revision: 5, lease: null });

    writeFileSync(join(dirs[garbage], 'results.txt'), '1 hit\n');
    feedTarget('target_body', 0);
    await until(async () => (await peer.scene(7)).rows.some(row => row.id === 'wolf' && row.hp === 0),
      'destination corpse');
    await peer.scene(7, [{ type: 'loot', id: 'wolf', count: 0, seq: 6 }]);
    await until(() => readCommand(dirs[garbage]) === '2 inspect wolf -\n', 'native corpse inspection');
    writeFileSync(join(dirs[garbage], 'results.txt'), '2 list previous_item,bandage,1,1,0\n');
    const list = await until(async () => (await peer.scene(7)).body?.rows, 'issued corpse token');
    assert.equal(list[0].token, 'previous_item');
    // The TCP client keeps its old UI while the connector consumes both frames.
    feedTarget('target_contested', 0, true);
    const destinationView = () => target.view({ ...end, id: account }, performance.now());
    await until(() => destinationView().some(row => row.id === 'target_contested'), 'corpse withdrawal');
    feedTarget('target_resolved', 0);
    await until(() => destinationView().some(row => row.id === 'wolf'), 'same-ID corpse reappearance');
    const claimed = await peer.scene(7, [{ type: 'claim', id: 'wolf', token: list[0].token, count: 1, seq: 7 }]);
    assert.equal(claimed.body?.outcome?.accepted, false);
    assert.equal(claimed.body?.rows, undefined);
    await delay(110);
    assert.equal(readCommand(dirs[garbage]), '2 inspect wolf -\n', 'old token dispatched a native claim');
    await peer.scene(7, [{ type: 'loot', id: 'wolf', count: 0, seq: 8 }]);
    await until(() => readCommand(dirs[garbage]) === '3 inspect wolf -\n', 'fresh corpse inspection');
    assert.deepEqual(registry.inspect(key), { key, owner: garbage, revision: 6, lease: null });

    peer.close();
    await until(() => server.stats().online === 0, 'first client departure');
    peer = client(server.port);
    peer.send({ type: 'join', v: 1, build: PLAYTEST, id: account, token, ...start });
    const restored = await peer.next('welcome');
    assert.equal(restored.characterId, characterId);
    assert.equal(restored.worldId, worldId);
    assert.equal(restored.spawn.level, garbage);
  } finally {
    peer?.close();
    await server?.close();
    await zones.stop();
    story.close();
    rmSync(root, { recursive: true, force: true });
  }
});
