import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const HEADER_SIZE = 36;
const VERTEX_SIZE = 12;
const TRIANGLE_SIZE = 16;
const TILE_SIZE = 4;
const RADIUS = 0.30;
const SKIN = 0.015;
const CLEARANCE_RADIUS = RADIUS - SKIN;
// Native Cordon wall contact briefly compresses the standing radius by about 24 mm.
const WALL_RADIUS = RADIUS - 0.025;
// CPHSimpleCharacter uses a smaller cylinder and head sphere above its wheel.
const BODY_RADIUS = RADIUS / 1.20 - SKIN;
// Preserve the configured standing/crouching headroom when narrowing the sweep.
const HEAD_OFFSET = BODY_RADIUS + SKIN;
const HEIGHTS = Object.freeze({ standing: 1.80, crouch: 1.34 });
const WALKABLE_NORMAL_Y = Math.SQRT1_2;
const STEP_HEIGHT = 0.30;
const STEP_DISTANCE = 0.90;
const SUPPORT_TOLERANCE = 0.05;
const MAX_MOVE = 16;

const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addScaled = (a, b, t) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const readPoint = (bytes, offset) => [bytes.readFloatLE(offset), bytes.readFloatLE(offset + 4), bytes.readFloatLE(offset + 8)];

function edge(a, b) {
  const direction = minus(b, a);
  return { a, b, direction, lengthSquared: dot(direction, direction) };
}

function face(a, b, c) {
  const normal = cross(minus(b, a), minus(c, a));
  const length = Math.hypot(...normal);
  if (length < 1e-12) return null;
  return { a, normal: normal.map((n) => n / length), edges: [edge(a, b), edge(b, c), edge(c, a)] };
}

function insideFace(triangle, point) {
  return triangle.edges.every(({ a, direction }) =>
    dot(cross(direction, minus(point, a)), triangle.normal) >= -1e-10);
}

// The inward edge tests are unchanged when the point is projected onto the face.
function edgeNearFace(segment, triangle, radius) {
  const start = dot(triangle.normal, minus(segment.a, triangle.a));
  const end = dot(triangle.normal, minus(segment.b, triangle.a));
  if (Math.abs(start) < radius && insideFace(triangle, segment.a)) return true;
  if (Math.abs(end) < radius && insideFace(triangle, segment.b)) return true;
  if (start * end >= 0) return false;
  return insideFace(triangle, addScaled(segment.a, segment.direction, start / (start - end)));
}

function pointNearEdge(point, segment, radiusSquared) {
  if (segment.lengthSquared === 0) {
    const delta = minus(point, segment.a);
    return dot(delta, delta) < radiusSquared;
  }
  const offset = minus(point, segment.a);
  const along = clamp(dot(offset, segment.direction) / segment.lengthSquared, 0, 1);
  const delta = addScaled(offset, segment.direction, -along);
  return dot(delta, delta) < radiusSquared;
}

function edgesNear(first, second, radiusSquared) {
  if (pointNearEdge(first.a, second, radiusSquared) || pointNearEdge(first.b, second, radiusSquared) ||
      pointNearEdge(second.a, first, radiusSquared) || pointNearEdge(second.b, first, radiusSquared)) return true;
  // Endpoint tests cover the constrained minimum if either closest point is
  // an endpoint, including parallel segments. Check the interior pair as well.
  const normal = cross(first.direction, second.direction);
  const denominator = dot(normal, normal);
  if (denominator === 0) return false;
  const offset = minus(second.a, first.a);
  const s = dot(cross(offset, second.direction), normal) / denominator;
  const t = dot(cross(offset, first.direction), normal) / denominator;
  if (s < 0 || s > 1 || t < 0 || t > 1) return false;
  const separation = dot(offset, normal);
  return separation * separation < radiusSquared * denominator;
}

function coreSweep(from, to, height, lift = 0) {
  const bottomFrom = [from.x, from.y + RADIUS + lift, from.z];
  const bottomTo = [to.x, to.y + RADIUS + lift, to.z];
  const topFrom = [from.x, from.y + height - HEAD_OFFSET, from.z];
  const topTo = [to.x, to.y + height - HEAD_OFFSET, to.z];
  if (from.x === to.x && from.z === to.z) {
    const bottom = from.y <= to.y ? bottomFrom : bottomTo;
    const top = from.y <= to.y ? topTo : topFrom;
    return { bottomFrom, bottomTo, edges: [edge(bottom, top)], faces: [] };
  }
  return { bottomFrom, bottomTo, edges: [edge(bottomFrom, topFrom), edge(topFrom, topTo),
    edge(topTo, bottomTo), edge(bottomTo, bottomFrom)],
  faces: [face(bottomFrom, topFrom, topTo), face(bottomFrom, topTo, bottomTo)].filter(Boolean) };
}

function hitsCore(core, triangle) {
  const radius = Math.abs(triangle.normal[1]) < WALKABLE_NORMAL_Y ? WALL_RADIUS : CLEARANCE_RADIUS;
  // FootProcess filters overhanging wheel contacts. Only the narrower body
  // can hit a rail whose entire face lies above the moving wheel centre.
  const highestWheelCentre = Math.max(core.bottomFrom[1], core.bottomTo[1]);
  if (triangle.edges.some(({ a }) => a[1] <= highestWheelCentre)) {
    const wheel = edge(core.bottomFrom, core.bottomTo);
    if (edgeNearFace(wheel, triangle, radius) ||
        triangle.edges.some((side) => edgesNear(wheel, side, radius * radius))) return true;
  }
  return core.edges.some((axis) => edgeNearFace(axis, triangle, BODY_RADIUS) ||
    triangle.edges.some((side) => edgesNear(axis, side, BODY_RADIUS * BODY_RADIUS))) ||
    core.faces.some((part) => triangle.edges.some((side) => edgeNearFace(side, part, BODY_RADIUS)));
}

function indexMesh(bytes, passable) {
  if (bytes.length < HEADER_SIZE || bytes.readUInt32LE(0) !== 4) throw Error('Expected level.cform version 4');
  const vertices = bytes.readUInt32LE(4), triangles = bytes.readUInt32LE(8);
  const start = HEADER_SIZE + vertices * VERTEX_SIZE;
  if (!vertices || !triangles || bytes.length !== start + triangles * TRIANGLE_SIZE) {
    throw Error('Invalid level.cform layout');
  }
  const min = readPoint(bytes, 12), max = readPoint(bytes, 24);
  if (min.some((value, axis) => !Number.isFinite(value) || !Number.isFinite(max[axis]) || value > max[axis])) {
    throw Error('Invalid level.cform bounds');
  }
  const width = 1 + Math.floor((max[0] - min[0]) / TILE_SIZE);
  const depth = 1 + Math.floor((max[2] - min[2]) / TILE_SIZE);
  const tiles = width * depth;
  if (!Number.isSafeInteger(tiles) || tiles > 1_000_000) throw Error('Invalid level.cform tile bounds');
  const tileX = (x) => clamp(Math.floor((x - min[0]) / TILE_SIZE), 0, width - 1);
  const tileZ = (z) => clamp(Math.floor((z - min[2]) / TILE_SIZE), 0, depth - 1);
  const vertex = (at) => HEADER_SIZE + bytes.readUInt32LE(at) * VERTEX_SIZE;
  const material = (at) => bytes.readUInt16LE(at + 12) & 0x3fff;
  const float = (at) => bytes.readFloatLE(at);
  for (let at = HEADER_SIZE; at < start; at += 4) {
    if (!Number.isFinite(float(at))) throw Error('Non-finite level.cform vertex');
  }

  const counts = new Uint32Array(tiles);
  function bin(fill) {
    let references = 0;
    for (let at = start; at < bytes.length; at += TRIANGLE_SIZE) {
      const a = vertex(at), b = vertex(at + 4), c = vertex(at + 8);
      if (a >= start || b >= start || c >= start) throw Error('Invalid level.cform triangle index');
      if (passable.has(material(at))) continue;
      const ax = float(a), bx = float(b), cx = float(c);
      const az = float(a + 8), bz = float(b + 8), cz = float(c + 8);
      const minX = tileX(Math.min(ax, bx, cx)), maxX = tileX(Math.max(ax, bx, cx));
      const minZ = tileZ(Math.min(az, bz, cz)), maxZ = tileZ(Math.max(az, bz, cz));
      references += (maxX - minX + 1) * (maxZ - minZ + 1);
      if (references > 24_000_000) throw Error('level.cform clearance index is too large');
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) fill(x * depth + z, at);
      }
    }
    return references;
  }

  const references = bin((tile) => { counts[tile]++; });
  const offsets = new Uint32Array(tiles + 1);
  for (let tile = 0; tile < tiles; tile++) offsets[tile + 1] = offsets[tile] + counts[tile];
  counts.fill(0);
  const entries = new Uint32Array(references);
  bin((tile, at) => { entries[offsets[tile] + counts[tile]++] = at; });

  function visit(low, high, inspect) {
    const x0 = tileX(low[0]), x1 = tileX(high[0]), z0 = tileZ(low[2]), z1 = tileZ(high[2]);
    const seen = x0 === x1 && z0 === z1 ? null : new Set();
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const tile = x * depth + z;
        for (let i = offsets[tile]; i < offsets[tile + 1]; i++) {
          const at = entries[i];
          if (seen?.has(at)) continue;
          seen?.add(at);
          const vertices = [vertex(at), vertex(at + 4), vertex(at + 8)];
          const overlaps = low.every((value, axis) => {
            const a = float(vertices[0] + axis * 4), b = float(vertices[1] + axis * 4), c = float(vertices[2] + axis * 4);
            return Math.max(a, b, c) >= value && Math.min(a, b, c) <= high[axis];
          });
          if (!overlaps) continue;
          const [a, b, c] = vertices.map((at) => readPoint(bytes, at));
          const triangle = face(a, b, c);
          if (triangle && inspect(triangle)) return { triangle: (at - start) / TRIANGLE_SIZE, material: material(at) };
        }
      }
    }
    return null;
  }

  return { min, max, visit, stats: Object.freeze({ vertices, triangles, references }) };
}

export function loadClearance(folder, level = 'l01_escape', options) {
  return buildClearance(() => readFileSync(join(folder, 'level.cform')), level, options);
}

export function createClearance(mesh, level = 'l01_escape', options) {
  return buildClearance(() => mesh, level, options);
}

function buildClearance(readMesh, level, { passableMaterials = [] } = {}) {
  if (typeof level !== 'string' || !/^[a-z0-9_]{1,64}$/.test(level)) throw Error('Invalid clearance level name');
  if (!Array.isArray(passableMaterials) || passableMaterials.some((id) => !Number.isInteger(id) || id < 0 || id > 0x3fff)) {
    throw Error('Invalid passable material IDs');
  }
  const mesh = indexMesh(readMesh(), new Set(passableMaterials));

  function valid(pose) {
    return pose && (pose.level === undefined || pose.level === level) &&
      [pose.x, pose.y, pose.z].every((n, axis) => Number.isFinite(n) && n >= mesh.min[axis] - 0.05 &&
        n <= mesh.max[axis] + (axis === 1 ? 2 : 0.05));
  }

  function supportHeight(pose) {
    const { x, y, z } = pose;
    let highest = null;
    mesh.visit([x, y - SUPPORT_TOLERANCE, z], [x, y + SUPPORT_TOLERANCE, z], (triangle) => {
      const normal = triangle.normal;
      if (Math.abs(normal[1]) < WALKABLE_NORMAL_Y) return false;
      const surface = triangle.a[1] - (normal[0] * (x - triangle.a[0]) + normal[2] * (z - triangle.a[2])) / normal[1];
      if (Math.abs(surface - y) <= SUPPORT_TOLERANCE && insideFace(triangle, [x, surface, z])) {
        highest = Math.max(highest ?? -Infinity, surface);
      }
      return false;
    });
    return highest;
  }

  function hit(from, to, height) {
    const low = [Math.min(from.x, to.x) - RADIUS, Math.min(from.y, to.y), Math.min(from.z, to.z) - RADIUS];
    const high = [Math.max(from.x, to.x) + RADIUS, Math.max(from.y, to.y) + height, Math.max(from.z, to.z) + RADIUS];
    const core = coreSweep(from, to, height);
    return mesh.visit(low, high, (triangle) => {
      const slope = Math.abs(triangle.normal[1]);
      if (slope >= WALKABLE_NORMAL_Y && slope < 1) {
        const upward = Math.sign(triangle.normal[1]);
        const above = (point) => upward * dot(triangle.normal, minus(point, triangle.a)) >= 0;
        if (above(core.bottomFrom) && above(core.bottomTo)) {
          // Keep the foot at its reported elevation on a walkable slope. The
          // lower sphere's offset puts its tangent on the slope at the feet.
          return hitsCore(coreSweep(from, to, height, RADIUS * (1 / slope - 1)), triangle);
        }
      }
      return hitsCore(core, triangle);
    });
  }

  function sweep(from, to, { stance = 'standing', endStance = stance, allowStep = false } = {}) {
    if (!valid(from) || !valid(to) || typeof stance !== 'string' || !Object.hasOwn(HEIGHTS, stance) ||
        typeof endStance !== 'string' || !Object.hasOwn(HEIGHTS, endStance) ||
        typeof allowStep !== 'boolean') return { clear: false, kind: 'invalid' };
    const horizontal = Math.hypot(from.x - to.x, from.z - to.z);
    if (Math.hypot(horizontal, from.y - to.y) > MAX_MOVE) return { clear: false, kind: 'range' };

    const startHeight = HEIGHTS[stance], endHeight = HEIGHTS[endStance];
    const travelHeight = Math.min(startHeight, endHeight);
    // The smaller volume fits inside the larger one. A stance change can occur
    // at the clear standing endpoint, before or after translation.
    const expansion = startHeight > endHeight ? hit(from, from, startHeight) :
      endHeight > startHeight ? hit(to, to, endHeight) : null;
    if (expansion) return { clear: false, kind: 'stance', ...expansion };

    const blocked = hit(from, to, travelHeight);
    if (!blocked) return { clear: true, kind: 'direct' };
    if (allowStep && horizontal > 0 && horizontal <= STEP_DISTANCE && Math.abs(to.y - from.y) <= STEP_HEIGHT + SKIN) {
      const startSupport = supportHeight(from), endSupport = supportHeight(to);
      const rise = startSupport !== null && endSupport !== null ? Math.abs(endSupport - startSupport) : 0;
      if (rise > SUPPORT_TOLERANCE && rise <= STEP_HEIGHT + 1e-6) {
        const highY = Math.max(from.y, to.y, startSupport, endSupport);
        const start = { ...from, y: highY }, end = { ...to, y: highY };
        if (!hit(from, start, travelHeight) && !hit(start, end, travelHeight) && !hit(end, to, travelHeight)) {
          return { clear: true, kind: 'step' };
        }
      }
    }
    return { clear: false, kind: 'blocked', ...blocked };
  }

  return { sweep, stats: mesh.stats };
}
