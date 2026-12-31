import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClearance } from '../src/clearance.mjs';
import { loadGeometry } from '../src/geometry.mjs';

export const cordon = 'l01_escape';
const stockHashes = {
  'level.ai': '3441eef80aca3de1409a21fe043ba10705f49782c2d9fc3ac5bd843e89fe2cd5',
  'level.cform': '6363d16e8a8f79ce0d9b746a04dbe870b73d15c18120afac4ae69f645283fed7',
};
const wallMaterials = new Map([[2, 'wood'], [3, 'concrete'], [13, 'metal_plate'], [18, 'bricks'], [19, 'wooden_board'], [78, 'concrete_box']]);

export function loadObstructionGeometry(folder) {
  for (const [file, expected] of Object.entries(stockHashes)) {
    const actual = createHash('sha256').update(readFileSync(join(folder, file))).digest('hex');
    if (actual !== expected) throw Error(`Expected pinned stock Cordon ${file}`);
  }
  return loadGeometry(folder, cordon, {
    createPlayerMoveCheck: (mesh, level, materials) => createClearance(mesh, level, materials).sweep,
  });
}

function point(geometry, x, z) {
  const node = geometry.nearestNode({ x, y: -20, z }, { radius: 0.5, maxVertical: 2 });
  if (node) return { level: cordon, x, y: node.y, z, flags: 0 };
}

export function classifyObstruction(geometry, from, to) {
  const sweep = geometry.allowsPlayerMove;
  if (!sweep(from, from).clear || !sweep(to, to).clear || Math.abs(from.y - to.y) > 0.25) return;
  if (geometry.allows(from, to) || geometry.allows(to, from)) return;
  const forward = geometry.allowsMovement(from, to), reverse = geometry.allowsMovement(to, from);
  const a = sweep(from, to), b = sweep(to, from);
  if (forward && reverse && a.clear && b.clear) return { kind: 'brush', from, to };
  if (forward || reverse || a.clear || b.clear || !wallMaterials.has(a.material) || a.material !== b.material) return;
  // Ensure both banks have a walkable approach before the wall is reached.
  for (const [start, end] of [[from, to], [to, from]]) {
    const near = { ...start, x: start.x + (end.x - start.x) * 0.20, y: start.y + (end.y - start.y) * 0.20,
      z: start.z + (end.z - start.z) * 0.20 };
    if (!geometry.allowsMovement(start, near) || !sweep(start, near).clear) return;
  }
  return { kind: 'wall', from, to, material: a.material, materialName: wallMaterials.get(a.material), triangle: a.triangle };
}

export function findObstructionCourses(geometry) {
  const selected = {};
  for (let x = -234; x < -212; x += 0.25) {
    for (let z = -178; z < -145; z += 0.25) {
      const from = point(geometry, x, z);
      if (!from) continue;
      for (const [dx, dz] of [[2, 0], [0, 2]]) {
        const to = point(geometry, x + dx, z + dz);
        // Filter the grid cheaply before evaluating the full capsule.
        if (!to || geometry.allows(from, to)) continue;
        const course = classifyObstruction(geometry, from, to);
        if (course) selected[course.kind] ??= course;
        if (selected.brush && selected.wall) return [selected.brush, selected.wall];
      }
    }
  }
  throw Error('Could not find both a passable brush course and a stock structural wall course');
}

export function obstructionTrials(courses, repeats) {
  if (!Number.isInteger(repeats) || repeats < 2 || repeats > 10) throw Error('Repeat count must be between 2 and 10');
  const trials = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const course of courses) {
      for (const [direction, from, to] of [['forward', course.from, course.to], ['reverse', course.to, course.from]]) {
        trials.push({ id: trials.length + 1, repeat, kind: course.kind, direction, from, to });
      }
    }
  }
  return trials;
}
