import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cordon, loadObstructionGeometry } from '../harness/movement-obstructions-plan.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { move } from '../src/world.mjs';

const pose = (x, y, z) => ({ level: cordon, x, y, z });
const waist = p => ({ ...p, y: p.y + 0.85 });

function fixture(t, material = 19) {
  const parent = realpathSync(tmpdir());
  const folder = mkdtempSync(join(parent, 'zonem-move-endpoint-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(folder)), parent);
    rmSync(folder, { recursive: true, force: true });
  });
  const bounds = [-4, -2, -4, 4, 5, 4];
  const graph = Buffer.alloc(56 + 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  [1, 7, ...bounds].forEach((value, i) => graph.writeFloatLE(value, 8 + 4 * i));
  graph.fill(0xff, 56, 68);
  writeFileSync(join(folder, 'level.ai'), graph);

  const corners = [[-0.5, 0, -1], [0.5, 3, -1], [0.5, 3, 1], [-0.5, 0, 1]];
  const at = 36 + 12 * corners.length;
  const mesh = Buffer.alloc(at + 32);
  [4, corners.length, 2].forEach((value, i) => mesh.writeUInt32LE(value, 4 * i));
  [...bounds, ...corners.flat()].forEach((value, i) => mesh.writeFloatLE(value, 12 + 4 * i));
  for (const [i, face] of [[0, 1, 2], [0, 2, 3]].entries()) {
    for (const [j, vertex] of face.entries()) mesh.writeUInt32LE(vertex, at + 16 * i + 4 * j);
    mesh.writeUInt16LE(material, at + 16 * i + 12);
  }
  writeFileSync(join(folder, 'level.cform'), mesh);
  return loadGeometry(folder);
}

function assertRejectedInBothDirections(geometry, low, high) {
  assert.equal(geometry.clearShot(waist(low), waist(high)), false);
  for (const [from, to] of [[low, high], [high, low]]) {
    const player = { pose: from, ack: 12, credit: 1, movedAt: 25 };
    assert.equal(move(player, { ...to, seq: 13 }, 50, { allowsMovement: geometry.allowsMovement }), 'OBSTRUCTED');
    assert.strictEqual(player.pose, from);
    assert.deepEqual([player.ack, player.credit, player.movedAt], [12, 1, 25]);
  }
}

test('limits the movement endpoint allowance to the length of a steep crossing', t => {
  const geometry = fixture(t);
  const low = pose(0, 0.25, 0.2), high = pose(0, 0.69, 0.2), contact = pose(0, 0.65, 0.2);
  for (const drift of [0, 0.002, 0.005])
    assertRejectedInBothDirections(geometry, low, { ...high, x: drift });
  assert.equal(geometry.allowsMovement(low, contact), true);
  assert.equal(geometry.allowsMovement(contact, low), true);
  assert.equal(geometry.allowsMovement(low, { ...contact, y: contact.y + 0.01 }), true);
  assert.equal(geometry.allowsMovement({ ...low, z: 2 }, { ...high, z: 2 }), true);
  // The older interaction query retains its separate near-vertical policy.
  assert.equal(geometry.allows(low, high), true);
  assert.equal(fixture(t, 37).allowsMovement(low, high), true);
});

test('pinned Cordon panel blocks a crossing beyond the endpoint allowance', { skip: !process.env.ZONEM_CORDON_GEOMETRY }, () => {
  const folder = process.env.ZONEM_CORDON_GEOMETRY;
  const geometry = loadObstructionGeometry(folder);
  const fd = openSync(join(folder, 'level.cform'), 'r');
  function bytes(length, at) {
    const buffer = Buffer.alloc(length);
    assert.equal(readSync(fd, buffer, 0, length, at), length);
    return buffer;
  }
  try {
    const triangleStart = 36 + 12 * bytes(36, 0).readUInt32LE(4);
    const face = bytes(16, triangleStart + 16 * 216614);
    assert.equal(face.readUInt16LE(12) & 0x3fff, 19);
    const points = [0, 4, 8].map(offset => bytes(12, 36 + 12 * face.readUInt32LE(offset)));
    const center = [0, 4, 8].map(axis => points.reduce((sum, point) => sum + point.readFloatLE(axis), 0) / 3);
    const contact = pose(center[0], center[1] - 0.85, center[2]);
    assertRejectedInBothDirections(geometry, { ...contact, y: contact.y - 0.4 }, { ...contact, y: contact.y + 0.04 });
    assert.equal(geometry.allowsMovement(contact, { ...contact, y: contact.y - 0.4 }), true);
  } finally { closeSync(fd); }
});
