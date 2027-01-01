import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const GRAPH_HEADER = 56;
const GRAPH_NODE = 23;
const NO_LINK = 0x7fffff;
const CFORM_HEADER = 36;
const CFORM_VERTEX = 12;
const CFORM_TRIANGLE = 16;
const TILE_SIZE = 4;
// Stock Anomaly 1.5.3 raw CFORM IDs (before Level_load remapping).
// Both foliage materials have flPassable. Tree trunks (39) are solid.
const bushMaterials = Object.freeze([37, 95]);
const WAIST_HEIGHT = 0.85;
const MAX_MOVE = 16;
const ENDPOINT_GRACE = 0.015;
const LEVEL_NAME = /^[a-z0-9_]{1,64}$/;

function point(buffer, offset) {
  return [0, 4, 8].map((delta) => buffer.readFloatLE(offset + delta));
}

function bounds(buffer, offset) {
  const min = point(buffer, offset);
  const max = point(buffer, offset + 12);
  if (min.some((value, axis) => !Number.isFinite(value) || !Number.isFinite(max[axis]) || value > max[axis])) {
    throw Error('Invalid bounds');
  }
  return { min, max };
}

function parseLevelGraph(bytes) {
  if (bytes.length < GRAPH_HEADER || bytes.readUInt32LE(0) !== 10) throw Error('Expected level.ai version 10');
  const count = bytes.readUInt32LE(4);
  const cellSize = bytes.readFloatLE(8);
  const heightRange = bytes.readFloatLE(12);
  const box = bounds(bytes, 16);
  if (!count || count >= NO_LINK || bytes.length !== GRAPH_HEADER + count * GRAPH_NODE ||
      !Number.isFinite(cellSize) || cellSize <= 0 || !Number.isFinite(heightRange) || heightRange <= 0) {
    throw Error('Invalid level.ai layout');
  }
  const rowLength = 1 + Math.round((box.max[2] - box.min[2]) / cellSize);
  const columnCount = 1 + Math.round((box.max[0] - box.min[0]) / cellSize);
  const cells = rowLength * columnCount;
  if (!Number.isSafeInteger(cells) || cells > 0x1000000) throw Error('Invalid level.ai grid dimensions');
  const base = (id) => GRAPH_HEADER + id * GRAPH_NODE;
  const packed = (id) => bytes.readUIntLE(base(id) + 18, 3);
  const height = (id) => box.min[1] + heightRange * bytes.readUInt16LE(base(id) + 21) / 65535;

  function link(id, direction) {
    const bit = direction * 23;
    return (bytes.readUInt32LE(base(id) + (bit >>> 3)) >>> (bit & 7)) & NO_LINK;
  }

  const neighbors = [[-1, 0], [0, 1], [1, 0], [0, -1]];
  const nonlocal = new Set();
  let last = -1;
  let directedLinks = 0;
  let oneWayLinks = 0;
  let stackedColumns = 0;
  let repeated = false;
  for (let id = 0; id < count; id++) {
    const cell = packed(id);
    if (cell < last || cell >= cells) throw Error('Invalid level.ai cell index');
    if (cell === last && !repeated) stackedColumns++;
    repeated = cell === last;
    last = cell;
    const x = Math.floor(cell / rowLength);
    const z = cell % rowLength;
    for (const [direction, [dx, dz]] of neighbors.entries()) {
      const target = link(id, direction);
      if (target === NO_LINK) continue;
      if (target >= count) throw Error('Invalid level.ai link target');
      if (z + dz < 0 || z + dz >= rowLength || packed(target) !== (x + dx) * rowLength + z + dz) {
        nonlocal.add(id * 4 + direction);
        continue;
      }
      directedLinks++;
      if (link(target, (direction + 2) % 4) !== id) oneWayLinks++;
    }
  }

  function node(id) {
    if (!Number.isInteger(id) || id < 0 || id >= count) throw RangeError('Invalid graph node ID');
    const cell = packed(id);
    return {
      id,
      x: box.min[0] + Math.floor(cell / rowLength) * cellSize,
      y: height(id),
      z: box.min[2] + (cell % rowLength) * cellSize,
      links: neighbors.map((_, direction) => {
        const target = link(id, direction);
        return target === NO_LINK || nonlocal.has(id * 4 + direction) ? null : target;
      }),
    };
  }

  function nearest({ x, y, z }, { radius = 1.5, maxVertical = 1.5 } = {}) {
    if (![x, y, z, radius, maxVertical].every(Number.isFinite) || radius < 0 || maxVertical < 0) {
      throw Error('Invalid graph query');
    }
    const minX = Math.max(0, Math.ceil((x - radius - box.min[0]) / cellSize));
    const maxX = Math.min(columnCount - 1, Math.floor((x + radius - box.min[0]) / cellSize));
    const minZ = Math.max(0, Math.ceil((z - radius - box.min[2]) / cellSize));
    const maxZ = Math.min(rowLength - 1, Math.floor((z + radius - box.min[2]) / cellSize));
    let closest = null;
    let distance = Infinity;
    for (let gx = minX; gx <= maxX; gx++) {
      for (let gz = minZ; gz <= maxZ; gz++) {
        const cell = gx * rowLength + gz;
        const dx = box.min[0] + gx * cellSize - x;
        const dz = box.min[2] + gz * cellSize - z;
        if (dx * dx + dz * dz > radius * radius) continue;
        let lo = 0;
        let hi = count;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (packed(mid) < cell) lo = mid + 1;
          else hi = mid;
        }
        for (let id = lo; id < count && packed(id) === cell; id++) {
          const dy = height(id) - y;
          const squared = dx * dx + dy * dy + dz * dz;
          if (Math.abs(dy) <= maxVertical && squared < distance) {
            closest = id;
            distance = squared;
          }
        }
      }
    }
    return closest === null ? null : node(closest);
  }

  return { count, cellSize, bounds: box, directedLinks, oneWayLinks, nonlocalLinks: nonlocal.size, stackedColumns, node, nearest };
}

function parseCollision(bytes, level) {
  if (bytes.length < CFORM_HEADER || bytes.readUInt32LE(0) !== 4) throw Error('Expected level.cform version 4');
  const vertexCount = bytes.readUInt32LE(4);
  const triangleCount = bytes.readUInt32LE(8);
  const box = bounds(bytes, 12);
  const trianglesStart = CFORM_HEADER + vertexCount * CFORM_VERTEX;
  if (!vertexCount || !triangleCount || bytes.length !== trianglesStart + triangleCount * CFORM_TRIANGLE) {
    throw Error('Invalid level.cform layout');
  }

  const width = 1 + Math.floor((box.max[0] - box.min[0]) / TILE_SIZE);
  const depth = 1 + Math.floor((box.max[2] - box.min[2]) / TILE_SIZE);
  const tileCount = width * depth;
  if (!Number.isSafeInteger(tileCount) || tileCount > 1_000_000) throw Error('Invalid level.cform tile bounds');
  const tileX = (x) => Math.min(width - 1, Math.max(0, Math.floor((x - box.min[0]) / TILE_SIZE)));
  const tileZ = (z) => Math.min(depth - 1, Math.max(0, Math.floor((z - box.min[2]) / TILE_SIZE)));
  const counts = new Uint32Array(tileCount);
  const kinds = new Uint8Array(triangleCount);
  let wallTriangles = 0;
  let references = 0;
  const vertex = (at) => CFORM_HEADER + bytes.readUInt32LE(at) * CFORM_VERTEX;
  const float = (at) => bytes.readFloatLE(at);

  for (let at = CFORM_HEADER; at < trianglesStart; at += 4) {
    if (!Number.isFinite(float(at))) throw Error('Non-finite level.cform vertex');
  }

  function triangleTiles(a, b, c) {
    const ax = float(a), bx = float(b), cx = float(c);
    const az = float(a + 8), bz = float(b + 8), cz = float(c + 8);
    return [tileX(Math.min(ax, bx, cx)), tileX(Math.max(ax, bx, cx)),
      tileZ(Math.min(az, bz, cz)), tileZ(Math.max(az, bz, cz))];
  }

  for (let at = trianglesStart; at < bytes.length; at += CFORM_TRIANGLE) {
    const a = vertex(at), b = vertex(at + 4), c = vertex(at + 8);
    if (a >= trianglesStart || b >= trianglesStart || c >= trianglesStart) throw Error('Invalid level.cform triangle index');
    const abX = float(b) - float(a), abY = float(b + 4) - float(a + 4), abZ = float(b + 8) - float(a + 8);
    const acX = float(c) - float(a), acY = float(c + 4) - float(a + 4), acZ = float(c + 8) - float(a + 8);
    const nx = abY * acZ - abZ * acY, ny = abZ * acX - abX * acZ, nz = abX * acY - abY * acX;
    const normalLengthSquared = nx * nx + ny * ny + nz * nz;
    if (normalLengthSquared < 1e-12) continue;
    // Movement checks only steep faces. A bullet can also cross a floor or hillside.
    const wall = ny * ny <= 0.2 * normalLengthSquared;
    kinds[(at - trianglesStart) / CFORM_TRIANGLE] = wall ? 1 : 2;
    if (wall) wallTriangles++;
    const [minX, maxX, minZ, maxZ] = triangleTiles(a, b, c);
    references += (maxX - minX + 1) * (maxZ - minZ + 1);
    if (references > 16_000_000) throw Error('level.cform collision index is too large');
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) counts[x * depth + z]++;
    }
  }

  const offsets = new Uint32Array(tileCount + 1);
  for (let tile = 0; tile < tileCount; tile++) offsets[tile + 1] = offsets[tile] + counts[tile];
  counts.fill(0);
  const triangles = new Uint32Array(references);
  // Fill each tile from both ends so movement still scans only the wall prefix.
  const other = new Uint32Array(tileCount);
  for (let i = 0; i < kinds.length; i++) {
    if (!kinds[i]) continue;
    const at = trianglesStart + i * CFORM_TRIANGLE;
    const [minX, maxX, minZ, maxZ] = triangleTiles(vertex(at), vertex(at + 4), vertex(at + 8));
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const tile = x * depth + z;
        const slot = kinds[i] === 1 ? offsets[tile] + counts[tile]++ : offsets[tile + 1] - ++other[tile];
        triangles[slot] = at;
      }
    }
  }

  function inBounds(pose) {
    return pose && (pose.level === undefined || pose.level === level) &&
      Number.isFinite(pose.x) && Number.isFinite(pose.y) && Number.isFinite(pose.z) &&
      pose.x >= box.min[0] - 0.05 && pose.x <= box.max[0] + 0.05 &&
      pose.y >= box.min[1] - 0.05 && pose.y <= box.max[1] + 2 &&
      pose.z >= box.min[2] - 0.05 && pose.z <= box.max[2] + 0.05;
  }

  function intersects(at, x, y, z, dx, dy, dz, grace) {
    const a = vertex(at), b = vertex(at + 4), c = vertex(at + 8);
    const ax = float(a), ay = float(a + 4), az = float(a + 8);
    const abX = float(b) - ax, abY = float(b + 4) - ay, abZ = float(b + 8) - az;
    const acX = float(c) - ax, acY = float(c + 4) - ay, acZ = float(c + 8) - az;
    const px = dy * acZ - dz * acY, py = dz * acX - dx * acZ, pz = dx * acY - dy * acX;
    const determinant = abX * px + abY * py + abZ * pz;
    if (Math.abs(determinant) < 1e-9) return false;
    const tx = x - ax, ty = y - ay, tz = z - az;
    const u = (tx * px + ty * py + tz * pz) / determinant;
    if (u < -1e-8 || u > 1 + 1e-8) return false;
    const qx = ty * abZ - tz * abY, qy = tz * abX - tx * abZ, qz = tx * abY - ty * abX;
    const v = (dx * qx + dy * qy + dz * qz) / determinant;
    if (v < -1e-8 || u + v > 1 + 1e-8) return false;
    const fraction = (acX * qx + acY * qy + acZ * qz) / determinant;
    return fraction > grace && fraction < 1 - grace;
  }

  function lineClear(from, to, range, lift, shot, walking = false) {
    if (!inBounds(from) || !inBounds(to)) return false;
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance > range + 1e-6) return false;
    const horizontal = Math.hypot(dx, dz);
    if (distance < 1e-8 || (!shot && !walking && horizontal < 0.001)) return true;

    const minX = tileX(Math.min(from.x, to.x)), maxX = tileX(Math.max(from.x, to.x));
    const minZ = tileZ(Math.min(from.z, to.z)), maxZ = tileZ(Math.max(from.z, to.z));
    // Movement contacts use distance along the full segment. Scaling by the
    // horizontal component makes the contact allowance grow on steep moves.
    const grace = shot ? 1e-7 : Math.min(ENDPOINT_GRACE / (walking ? distance : horizontal), 0.2);
    const y = from.y + lift;
    for (let x = minX; x <= maxX; x++) {
      // Restrict each column to the part of the ray inside it. Include both
      // tiles on a boundary to preserve grazing hits and reversed rays.
      let startZ = minZ, endZ = maxZ;
      if (minX !== maxX && minZ !== maxZ) {
        const edge = box.min[0] + x * TILE_SIZE;
        const enter = (edge - from.x) / dx;
        const exit = (edge + TILE_SIZE - from.x) / dx;
        const first = x === minX ? (dx > 0 ? from.z : to.z) : from.z + dz * enter;
        const last = x === maxX ? (dx > 0 ? to.z : from.z) : from.z + dz * exit;
        startZ = Math.max(minZ, tileZ(Math.min(first, last) - 1e-6));
        endZ = Math.min(maxZ, tileZ(Math.max(first, last) + 1e-6));
      }
      for (let z = startZ; z <= endZ; z++) {
        const tile = x * depth + z;
        const end = shot ? offsets[tile + 1] : offsets[tile] + counts[tile];
        for (let index = offsets[tile]; index < end; index++) {
          const at = triangles[index];
          if (walking && bushMaterials.includes(bytes.readUInt16LE(at + 12) & 0x3fff)) continue;
          if (intersects(at, from.x, y, from.z, dx, dy, dz, grace)) return false;
        }
      }
    }
    return true;
  }

  return {
    allows: (a,b,range=MAX_MOVE,lift=WAIST_HEIGHT) => lineClear(a,b,range,lift,false),
    allowsMovement: (a,b) => lineClear(a,b,MAX_MOVE,WAIST_HEIGHT,false,true),
    clearShot: (a,b) => lineClear(a,b,120,0,true),
    stats: { vertexCount, triangleCount, wallTriangles }
  };
}

export function loadGeometry(folder, level = 'l01_escape', { createPlayerMoveCheck } = {}) {
  if (typeof level !== 'string' || !LEVEL_NAME.test(level)) throw Error('Invalid geometry level name');
  const graph = parseLevelGraph(readFileSync(join(folder, 'level.ai')));
  const mesh = readFileSync(join(folder, 'level.cform'));
  const collision = parseCollision(mesh, level);
  return {
    allows: collision.allows,
    allowsMovement: collision.allowsMovement,
    clearShot: collision.clearShot,
    ...(createPlayerMoveCheck && { allowsPlayerMove: createPlayerMoveCheck(mesh, level, { passableMaterials: bushMaterials }) }),
    nearestNode: graph.nearest,
    stats: {
      nodes: graph.count, cellSize: graph.cellSize, directedLinks: graph.directedLinks,
      oneWayLinks: graph.oneWayLinks, nonlocalLinks: graph.nonlocalLinks, stackedColumns: graph.stackedColumns,
      ...collision.stats,
    },
  };
}
