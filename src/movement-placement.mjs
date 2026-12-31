const headerSize = 36;
const vertexSize = 12;
const triangleSize = 16;
// The pinned stock arrival survey needed at most 7.5 cm. Other overlaps
// require a settled native placement before they are eligible for enforcement.
const maxSettleLift = 0.075;
const barycentricEpsilon = 1e-8;
const standing = Object.freeze({ stance: 'standing' });

function validArrival(pose, level) {
  return pose?.level === level && [pose.x, pose.y, pose.z].every(Number.isFinite) &&
    Number.isSafeInteger(pose.levelVertexId) && pose.levelVertexId >= 0 && pose.levelVertexId < 0xffffffff &&
    Number.isSafeInteger(pose.gameVertexId) && pose.gameVertexId >= 0 && pose.gameVertexId < 0xffff;
}

function triangleFloor(mesh, start, count, { triangle, material }, pose) {
  if (!Number.isSafeInteger(triangle) || triangle < 0 || triangle >= count) return;
  const at = start + triangle * triangleSize;
  if ((mesh.readUInt16LE(at + 12) & 0x3fff) !== material) return;
  const offsets = [0, 4, 8].map((offset) => headerSize + mesh.readUInt32LE(at + offset) * vertexSize);
  if (offsets.some((offset) => offset >= start)) return;
  const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = offsets.map((offset) =>
    [0, 4, 8].map((axis) => mesh.readFloatLE(offset + axis)));
  const abX = bx - ax, abY = by - ay, abZ = bz - az;
  const acX = cx - ax, acY = cy - ay, acZ = cz - az;
  const nx = abY * acZ - abZ * acY;
  const nz = abX * acY - abY * acX;
  const determinant = abX * acZ - abZ * acX;
  // Match the capsule's walkable slope limit of 45 degrees. The projected
  // triangle must also contain the feet. A nearby edge is not floor support.
  if (!Number.isFinite(determinant) || determinant === 0 || determinant ** 2 < nx ** 2 + nz ** 2) return;
  const dx = pose.x - ax, dz = pose.z - az;
  const u = (dx * acZ - dz * acX) / determinant;
  const v = (abX * dz - abZ * dx) / determinant;
  if (u < -barycentricEpsilon || v < -barycentricEpsilon || u + v > 1 + barycentricEpsilon) return;
  return ay + abY * u + acY * v;
}

// The caller supplies a trusted all.spawn portal arrival and the existing
// indexed capsule sweep for this exact mesh. Call before publishing the
// authoritative arrival. This factory does not grant move-packet exceptions.
export function createPortalPlacement(mesh, level, sweep) {
  if (typeof level !== 'string' || !/^[a-z0-9_]{1,64}$/.test(level) || typeof sweep !== 'function')
    throw Error('Expected a portal level and its capsule sweep');
  if (!Buffer.isBuffer(mesh) || mesh.length < headerSize || mesh.readUInt32LE(0) !== 4)
    throw Error('Expected a CFORM v4 mesh for portal placement');
  const vertices = mesh.readUInt32LE(4), triangles = mesh.readUInt32LE(8);
  const start = headerSize + vertices * vertexSize;
  if (!vertices || !triangles || mesh.length !== start + triangles * triangleSize)
    throw Error('Invalid CFORM layout for portal placement');

  return function placeArrival(authored) {
    if (!validArrival(authored, level)) return { kind: 'unverified', pose: authored };
    const contact = sweep(authored, authored, standing);
    if (contact.clear) return { kind: 'clear', pose: authored };
    if (contact.kind !== 'blocked') return { kind: 'obstructed', pose: authored, contact };

    const y = triangleFloor(mesh, start, triangles, contact, authored);
    const lift = y - authored.y;
    if (!(lift > 0 && lift <= maxSettleLift)) return { kind: 'obstructed', pose: authored, contact };
    const settled = { ...authored, y };
    const remaining = sweep(settled, settled, standing);
    if (!remaining.clear) return { kind: 'obstructed', pose: authored, contact, remaining };
    return { kind: 'settled', pose: settled, contact, lift };
  };
}
