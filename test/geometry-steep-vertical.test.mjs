import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cordon, loadObstructionGeometry } from '../harness/movement-obstructions-plan.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { move } from '../src/world.mjs';

const pose = (x, y, z, flags = 0) => ({ level: cordon, x, y, z, flags });
const waist = (p) => ({ ...p, y: p.y + 0.85 });

function leaningPanel(t, material) {
  const parent = tmpdir();
  const dir = mkdtempSync(join(parent, 'zonem-leaning-panel-'));
  t.after(() => {
    if (dirname(dir) === parent) rmSync(dir, { recursive: true, force: true });
  });
  const bounds = [-4, -2, -4, 4, 5, 4];
  const graph = Buffer.alloc(56 + 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  [1, 7, ...bounds].forEach((value, i) => graph.writeFloatLE(value, 8 + 4 * i));
  graph.fill(0xff, 56, 68);
  writeFileSync(join(dir, 'level.ai'), graph);

  const corners = [[-0.5, 0, -1], [0.5, 3, -1], [0.5, 3, 1], [-0.5, 0, 1]];
  const trianglesAt = 36 + 12 * corners.length;
  const mesh = Buffer.alloc(trianglesAt + 32);
  [4, corners.length, 2].forEach((value, i) => mesh.writeUInt32LE(value, i * 4));
  bounds.forEach((value, i) => mesh.writeFloatLE(value, 12 + 4 * i));
  corners.flat().forEach((value, i) => mesh.writeFloatLE(value, 36 + 4 * i));
  for (const [i, indices] of [[0, 1, 2], [0, 2, 3]].entries()) {
    const at = trianglesAt + 16 * i;
    indices.forEach((index, j) => mesh.writeUInt32LE(index, at + 4 * j));
    mesh.writeUInt16LE(material, at + 12);
  }
  writeFileSync(join(dir, 'level.cform'), mesh);
  return loadGeometry(dir);
}

function blocksCrossing(geometry, from, to) {
  for (const drift of [0.002, 0, 0.0005]) {
    const end = { ...to, x: to.x + drift };
    for (const [start, destination] of [[from, end], [end, from]]) {
      const player = { pose: start, ack: 0, credit: 1, movedAt: 0 };
      assert.equal(move(player, { ...destination, seq: 1 }, 100, geometry), 'OBSTRUCTED',
        `drift ${drift}, direction ${Math.sign(destination.y - start.y)}`);
      assert.strictEqual(player.pose, start);
      assert.equal(player.ack, 0);
      assert.equal(player.credit, 1);
    }
  }
}

test('normal movement checks vertical and near-vertical crossings of a steep static face', (t) => {
  const geometry = leaningPanel(t, 19);
  blocksCrossing(geometry, pose(0, 0.25, 0), pose(0, 1.05, 0));
  blocksCrossing(geometry, pose(0, 0.25, 0, 1), pose(0, 1.05, 0, 1));

  const from = pose(0, 0.25, 0);
  const contact = pose(0, 0.65, 0);
  assert.equal(geometry.allowsMovement(from, contact), true);
  assert.equal(geometry.allowsMovement(contact, from), true);
  assert.equal(geometry.allowsMovement(pose(0, 0.25, 2), pose(0, 1.05, 2)), true);
});

test('an equivalent face marked as passable foliage stays passable to walking', (t) => {
  const geometry = leaningPanel(t, 37);
  const from = pose(0, 0.25, 0), to = pose(0, 1.05, 0);
  assert.equal(geometry.allowsMovement(from, to), true);
  assert.equal(geometry.clearShot(waist(from), waist(to)), false);
});

test('pinned stock Cordon rejects a vertical crossing of Rookie Village panel 216614', {
  skip: !process.env.ZONEM_CORDON_GEOMETRY,
}, () => {
  const { allowsMovement, clearShot, nearestNode } = loadObstructionGeometry(process.env.ZONEM_CORDON_GEOMETRY);
  const from = pose(-220.06936645507812, -19.47209294637044, -170.34850565592447);
  const to = { ...from, y: from.y + 0.8 };
  assert.equal(clearShot(waist(from), waist(to)), false);
  blocksCrossing({ allowsMovement }, from, to);

  const openGround = nearestNode({ x: -222, y: -20, z: -169 }, { radius: 0.5, maxVertical: 2 });
  assert.ok(openGround);
  const start = pose(-222, openGround.y, -169);
  const player = { pose: start, ack: 0, credit: 1, movedAt: 0 };
  assert.equal(move(player, { ...start, y: start.y + 0.8, seq: 1 }, 100, { allowsMovement }), undefined);
  assert.equal(player.pose.y, start.y + 0.8);
  assert.equal(player.ack, 1);
});
