import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ground = (x1, x2, z1, z2, y1 = 0, y2 = y1) =>
  [[x1, y1, z1], [x2, y2, z1], [x2, y2, z2], [x1, y1, z2]];
const wall = (x, z1, z2, y = 0) =>
  [[x, y, z1], [x, y + 2, z1], [x, y + 2, z2], [x, y, z2]];

function writeMap(root, level, bounds, surfaces) {
  const folder = join(root, level);
  mkdirSync(folder);
  // A single unlinked node is enough for the synthetic collision replay.
  const graph = Buffer.alloc(56 + 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  [1, bounds[4] - bounds[1], ...bounds].forEach((value, i) => graph.writeFloatLE(value, 8 + 4 * i));
  graph.fill(0xff, 56, 68);
  writeFileSync(join(folder, 'level.ai'), graph);

  const triangleStart = 36 + surfaces.length * 4 * 12;
  const collision = Buffer.alloc(triangleStart + surfaces.length * 2 * 16);
  collision.writeUInt32LE(4, 0);
  collision.writeUInt32LE(surfaces.length * 4, 4);
  collision.writeUInt32LE(surfaces.length * 2, 8);
  bounds.forEach((value, i) => collision.writeFloatLE(value, 12 + 4 * i));
  for (const [i, [corners, material = 0]] of surfaces.entries()) {
    corners.flat().forEach((value, j) => collision.writeFloatLE(value, 36 + 48 * i + 4 * j));
    for (const [j, triangle] of [[0, 1, 2], [0, 2, 3]].entries()) {
      const at = triangleStart + 32 * i + 16 * j;
      triangle.forEach((corner, k) => collision.writeUInt32LE(4 * i + corner, at + 4 * k));
      collision.writeUInt16LE(material, at + 12);
    }
  }
  writeFileSync(join(folder, 'level.cform'), collision);
}

export function withMovementFixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-movement-clearance-'));
  try {
    writeMap(root, 'l01_escape', [-8, -2, -8, 40, 25, 700], [
      [ground(-8, 8, -8, 3.5)],
      [wall(0, -1, 1)],
      [wall(0, -3, -2), 37],
      [ground(-3, -2, -1, 1, 1.5)],
      [ground(-2, 2, 3.5, 5, 0, 1)],
      [wall(0, 3.5, 5, 0.5), 95],
      [wall(1.6, 3.5, 5, 0.9), 39],
      [ground(20, 40, 670, 700, 16.519125)],
      [wall(27.1, 680, 683, 16.519125), 37],
    ]);
    writeMap(root, 'l02_garbage', [20, -2, -345, 42, 5, -310], [
      [ground(20, 42, -345, -310, 0.48908)],
      [wall(31, -328, -325, 0.48908)],
    ]);
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
