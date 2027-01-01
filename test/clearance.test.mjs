import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { connect } from '../client/session.mjs';
import { loadConfig, run } from '../dedicated/server.mjs';
import { loadClearance } from '../src/clearance.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { cordonSpawn, move, PLAYTEST } from '../src/world.mjs';

const pose = (x, y = 0, z = 0) => ({ level: 'l01_escape', x, y, z });
const bounds = [-20, -5, -20, 20, 5, 20];

function quad(a, b, c, d, material = 0) {
  return [{ vertices: [a, b, c], material }, { vertices: [a, c, d], material }];
}

function floor(x0 = -10, x1 = 10, y0 = 0, y1 = y0) {
  return quad([x0, y0, -3], [x1, y1, -3], [x1, y1, 3], [x0, y0, 3]);
}

function wall(y0, y1, z0 = -2, z1 = 2, material = 0) {
  return quad([0, y0, z0], [0, y0, z1], [0, y1, z1], [0, y1, z0], material);
}

function fixture(t, triangles, origin = [0, 0, 0]) {
  const folder = mkdtempSync(join(tmpdir(), 'zonem-clearance-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vertices = triangles.flatMap((triangle) => triangle.vertices);
  const start = 36 + vertices.length * 12;
  const mesh = Buffer.alloc(start + triangles.length * 16);
  mesh.writeUInt32LE(4, 0);
  mesh.writeUInt32LE(vertices.length, 4);
  mesh.writeUInt32LE(triangles.length, 8);
  [...bounds, ...vertices.flat()].forEach((n, index) => mesh.writeFloatLE(n + origin[index % 3], 12 + index * 4));
  for (const [index, triangle] of triangles.entries()) {
    const at = start + index * 16;
    for (let i = 0; i < 3; i++) mesh.writeUInt32LE(index * 3 + i, at + i * 4);
    mesh.writeUInt32LE(triangle.material, at + 12);
  }
  writeFileSync(join(folder, 'level.cform'), mesh);
  const graph = Buffer.alloc(56 + 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  graph.writeFloatLE(1, 8);
  graph.writeFloatLE(1, 12);
  graph.fill(255, 56, 68);
  writeFileSync(join(folder, 'level.ai'), graph);
  return { folder, mesh };
}

function load(t, triangles) {
  return loadClearance(fixture(t, triangles).folder);
}

test('sweeps both ways through a thin wall and catches grazing the corner with the capsule side', (t) => {
  const geometry = load(t, [...floor(), ...wall(0, 2, -1, 1)]);
  const left = pose(-6), right = pose(6);
  assert.equal(geometry.sweep(left, right).kind, 'blocked');
  assert.equal(geometry.sweep(right, left).kind, 'blocked');
  assert.equal(geometry.sweep(pose(-1, 0, 1.25), pose(1, 0, 1.25)).kind, 'blocked');
  assert.deepEqual(geometry.sweep(pose(-1, 0, 1.3), pose(1, 0, 1.3)), { clear: true, kind: 'direct' });
  assert.equal(geometry.sweep(pose(0), pose(0)).kind, 'blocked');
  assert.equal(geometry.sweep(pose(-0.3, 0, -1), pose(-0.3, 0, 1)).clear, true);
});

test('allows native wall compression and retreat while rejecting deeper contact and crossings', (t) => {
  const geometry = load(t, [...floor(), ...wall(0, 2, -1, 1)]);
  for (const side of [-1, 1]) {
    const start = pose(side * 0.42), contact = pose(side * 0.2772);
    assert.equal(geometry.sweep(start, contact).clear, true);
    assert.equal(geometry.sweep(contact, start).clear, true);
    assert.equal(geometry.sweep(contact, pose(side * 0.274)).kind, 'blocked');
    assert.equal(geometry.sweep(contact, pose(-side * 0.42)).kind, 'blocked');
  }
});

test('matches the narrower Monolith torso without shrinking the wheel beneath a projecting board', (t) => {
  const rail = load(t, [...wall(1.1, 1.5), ...wall(0.315, 0.41)]);
  const low = load(t, wall(0.1, 0.5));
  for (const side of [-1, 1]) {
    const approach = pose(side * 0.45), contact = pose(side * 0.24);
    assert.equal(rail.sweep(approach, contact).clear, true);
    assert.equal(rail.sweep(approach, pose(side * 0.23)).clear, false);
    assert.equal(rail.sweep(approach, pose(-side * 0.45)).clear, false);
    assert.equal(low.sweep(approach, contact).clear, false);
  }
});

test('detects a small face entirely inside the swept axis and a crossing without endpoint overlap', (t) => {
  const geometry = load(t, [{ vertices: [[-0.02, 0.95, -0.02], [0.02, 1, 0.02], [-0.03, 1.02, 0.02]], material: 0 }]);
  assert.equal(geometry.sweep(pose(-2), pose(-2)).clear, true);
  assert.equal(geometry.sweep(pose(2), pose(2)).clear, true);
  assert.equal(geometry.sweep(pose(-2), pose(2)).kind, 'blocked');
});

test('permits crouching under a ceiling and verifies stance changes at the standing endpoint', (t) => {
  const geometry = load(t, [...floor(), ...floor(-0.4, 0.4, 1.55)]);
  assert.equal(geometry.sweep(pose(-1), pose(1)).clear, false);
  assert.equal(geometry.sweep(pose(-1), pose(1), { stance: 'crouch' }).clear, true);
  assert.equal(geometry.sweep(pose(-1), pose(0), { endStance: 'crouch' }).clear, true);
  assert.equal(geometry.sweep(pose(0), pose(1), { stance: 'crouch', endStance: 'standing' }).clear, true);
  assert.equal(geometry.sweep(pose(0), pose(0), { stance: 'crouch', endStance: 'standing' }).kind, 'stance');
  assert.equal(geometry.sweep(pose(0), pose(0, 2), { stance: 'crouch' }).clear, false);
});

test('follows a walkable slope in both directions and blocks vertical floor tunneling', (t) => {
  const geometry = load(t, floor(-2, 2, -1, 1));
  assert.equal(geometry.sweep(pose(-1, -0.5), pose(1, 0.5)).clear, true);
  assert.equal(geometry.sweep(pose(1, 0.5), pose(-1, -0.5)).clear, true);
  assert.equal(geometry.sweep(pose(0, 2), pose(0, -2)).clear, false);
  assert.equal(geometry.sweep(pose(0, -2), pose(0, 2)).clear, false);
  assert.equal(geometry.sweep(pose(1, 0.45), pose(1, 0.45)).clear, false);
  const steep = load(t, floor(-1, 1, -2, 2));
  assert.equal(steep.sweep(pose(-0.5, -1), pose(0.5, 1), { allowStep: true }).clear, false);
});

test('tries a small supported step in either direction and tests clearance for all three legs', (t) => {
  const stair = [...floor(-2, 0), ...floor(0, 2, 0.24), ...wall(0, 0.24)];
  const geometry = load(t, stair);
  const bottom = pose(-0.4), top = pose(0.4, 0.24);
  assert.equal(geometry.sweep(bottom, top).kind, 'blocked');
  assert.deepEqual(geometry.sweep(bottom, top, { allowStep: true }), { clear: true, kind: 'step' });
  assert.deepEqual(geometry.sweep(top, bottom, { allowStep: true }), { clear: true, kind: 'step' });
  const ceiling = load(t, [...stair, ...floor(-2, -0.1, 1.9)]);
  assert.equal(ceiling.sweep(bottom, top, { allowStep: true }).clear, false);
  const unsupported = load(t, [...floor(-2, 0), ...wall(0, 0.24)]);
  assert.equal(unsupported.sweep(bottom, top, { allowStep: true }).clear, false);
  const high = load(t, [...floor(-2, 0), ...floor(0, 2, 0.45), ...wall(0, 0.45)]);
  assert.equal(high.sweep(bottom, pose(0.4, 0.45), { allowStep: true }).clear, false);
});

test('checks geometry and requests and excludes only explicitly supplied material IDs', (t) => {
  const { folder, mesh } = fixture(t, wall(0, 2, -2, 2, 0x8007));
  const geometry = loadClearance(folder);
  assert.equal(geometry.sweep(pose(-1), pose(1)).material, 7);
  assert.equal(loadClearance(folder, 'l01_escape', { passableMaterials: [7] }).sweep(pose(-1), pose(1)).clear, true);
  assert.equal(geometry.sweep(pose(-1), { ...pose(1), level: 'l02_garbage' }).kind, 'invalid');
  assert.equal(geometry.sweep(pose(-1), pose(Infinity)).kind, 'invalid');
  assert.equal(geometry.sweep(pose(-1), pose(21)).kind, 'invalid');
  assert.equal(geometry.sweep(pose(-1), pose(1), { stance: 'run' }).kind, 'invalid');
  assert.equal(geometry.sweep(pose(-9), pose(9)).kind, 'range');
  assert.throws(() => loadClearance(folder, 'l01_escape', { passableMaterials: [-1] }), /Invalid passable/);
  mesh.writeUInt32LE(99, mesh.length - 16);
  writeFileSync(join(folder, 'level.cform'), mesh);
  assert.throws(() => loadClearance(folder), /triangle index/);
});

test('the optional movement check leaves thin ray and sight queries on their original paths', (t) => {
  const { folder } = fixture(t, floor(-0.4, 0.4, 1.55));
  assert.equal(loadGeometry(folder).allowsPlayerMove, undefined);
  const calls = [];
  const geometry = loadGeometry(folder, 'l01_escape', {
    createPlayerMoveCheck(mesh, level) {
      assert.ok(Buffer.isBuffer(mesh));
      assert.equal(level, 'l01_escape');
      return (_from, _to, options) => { calls.push(options); return false; };
    },
  });
  assert.equal(geometry.allows(pose(-1), pose(1)), true);
  assert.equal(geometry.clearShot(pose(-1), pose(1)), true);
  const player = { pose: { ...pose(0), flags: 1 }, ack: 0, credit: 2, movedAt: 0 };
  const previous = structuredClone(player);
  assert.equal(move(player, { ...pose(0), flags: 0, seq: 1 }, 0, geometry), 'OBSTRUCTED');
  assert.deepEqual(player, previous);
  assert.deepEqual(calls, [{ stance: 'crouch', endStance: 'standing', allowStep: true }]);
  assert.equal(move(player, { ...pose(0), flags: 3, seq: 1 }, 0, geometry), undefined);
  assert.equal(calls.length, 1);
  assert.equal(move(player, { ...pose(5), seq: 2 }, 0, geometry), 'TOO_FAST');
  assert.equal(calls.length, 1);
});

async function availablePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test('dedicated clearance is opt-in, observes or denies the same posture change, and logs only aggregate counts',
  { timeout: 10000 }, async (t) => {
    const spawn = cordonSpawn(0);
    const { folder } = fixture(t, [...floor(), ...floor(0.55, 1.35, 1.55)], [spawn.x, spawn.y, spawn.z]);
    const config = join(folder, 'server.cfg');
    const token = '8'.repeat(64);
    const id = 'clearance-test-player';
    writeFileSync(join(folder, 'accounts.json'), JSON.stringify({ [id]: token }));
    writeFileSync(config, 'playerClearance=Audit\n');
    assert.throws(() => loadConfig(folder), /playerClearance must be off, audit, or enforce/);
    writeFileSync(config, 'playerClearance=enforce\n');
    await assert.rejects(run(folder), /requires geometry for at least one enabled level/);

    for (const mode of ['off', 'audit', 'enforce']) {
      const port = await availablePort();
      writeFileSync(config, `port=${port}\ngeometryDir=.\ngarbageGeometryDir=.\npersistCharacters=false\n` +
        (mode === 'off' ? '' : `playerClearance=${mode}\n`));
      assert.equal(loadConfig(folder).playerClearance, mode);
      const app = await run(folder);
      const welcome = Promise.withResolvers(), pong = Promise.withResolvers();
      const corrections = [];
      let pending = welcome;
      const session = connect({ port, id, token, build: PLAYTEST }, spawn, (frame) => {
        if (frame.type === 'welcome') welcome.resolve(frame);
        if (frame.type === 'pong') pong.resolve(frame);
        if (frame.type === 'correction') corrections.push(frame);
      }, (error) => pending.reject(error));
      try {
        const { spawn: start } = await welcome.promise;
        pending = pong;
        const under = { x: start.x + 0.9, y: start.y, z: start.z };
        session.send({ type: 'move', seq: 1, ...under, flags: 1 });
        session.send({ type: 'move', seq: 2, ...under, flags: 0 });
        session.send({ type: 'ping' });
        await pong.promise;
        assert.equal(app.server.stats().moves, mode === 'enforce' ? 1 : 2);
        assert.equal(app.server.stats().rejected, mode === 'enforce' ? 1 : 0);
        assert.equal(corrections.length, mode === 'enforce' ? 1 : 0);
        if (mode === 'enforce') assert.equal(corrections[0].pose.flags, 1);
      } finally {
        session.close();
        await app.stop();
      }
      const log = readFileSync(join(folder, 'logs/server.log'), 'utf8');
      if (mode === 'off') assert.doesNotMatch(log, /Player clearance/);
      if (mode === 'audit') assert.match(log, /mode=audit level=l01_escape checks=2 wouldReject=1 rejected=0/);
      if (mode === 'enforce') assert.match(log, /mode=enforce level=l01_escape checks=2 wouldReject=0 rejected=1/);
      assert.doesNotMatch(log, /l02_garbage|clearance-test-player|-220\.23256/);
    }
  });
