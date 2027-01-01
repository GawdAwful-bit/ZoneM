import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const subtract = (a, b) => a.map((x, i) => x - b[i]);
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const inverse = (point, { origin, axes }) => {
  const offset = subtract(point, origin);
  return axes.map(axis => dot(axis, offset));
};
const deg = angle => angle * Math.PI / 180;

// The stock v4 skeletal OGF has bone-name records (13) and IK/shape records (16).
// Read the bind-pose collision boxes, including the separate handle on the stock door.
export function boneBoxes(data) {
  const chunks = new Map();
  for (let offset = 0; offset < data.length;) {
    const id = data.readUInt32LE(offset), start = offset + 8;
    offset = start + data.readUInt32LE(offset + 4);
    assert(offset <= data.length && !chunks.has(id), 'Invalid OGF chunk');
    chunks.set(id, data.subarray(start, offset));
  }
  assert.equal(chunks.get(1)?.[0], 4, 'Expected OGF v4');
  const names = chunks.get(13), ik = chunks.get(16);
  assert(names && ik, 'Expected a skeletal OGF with IK shapes');
  const bones = new Map(), boxes = [];
  let nameAt = 4, ikAt = 0;
  const string = (bytes, at) => {
    const end = bytes.indexOf(0, at);
    assert(end >= at, 'Unterminated OGF name');
    return [bytes.toString('latin1', at, end), end + 1];
  };
  const vector = at => [0, 4, 8].map(i => ik.readFloatLE(at + i));
  for (let i = 0; i < names.readUInt32LE(0); i++) {
    const [name, parentAt] = string(names, nameAt);
    const [parent, nextName] = string(names, parentAt);
    nameAt = nextName + 60;
    const version = ik.readUInt32LE(ikAt);
    const [material, shape] = string(ik, ikAt + 4);
    const kind = ik.readUInt16LE(shape), flags = ik.readUInt16LE(shape + 2);
    const typeEnd = shape + 112 + 72 + (version > 0 ? 4 : 0);
    const [rx, ry, rz] = vector(typeEnd);
    const [sh, sp, sb] = [ry, rx, rz].map(angle => Math.sin(-angle));
    const [ch, cp, cb] = [ry, rx, rz].map(angle => Math.cos(-angle));
    const bind = { origin: vector(typeEnd + 12), axes: [
      [ch*cb-sp*sh*sb, -cp*sb, sp*ch*sb+sh*cb],
      [sp*sh*cb+ch*sb, cp*cb, sh*sb-sp*ch*cb],
      [-cp*sh, sp, cp*ch],
    ] };
    assert(!parent || bones.has(parent), `Unknown parent for ${name}`);
    const chain = [...(bones.get(parent) ?? []), bind];
    bones.set(name, chain);
    if (kind === 1) boxes.push({
      name, material, flags, half: vector(shape + 52),
      frames: [...chain, { origin: vector(shape + 40), axes: [4, 16, 28].map(i => vector(shape + i)) }],
    });
    else assert.equal(kind, 0, `Unexpected shape for ${name}`);
    ikAt = typeEnd + 40;
  }
  assert(nameAt === names.length && ikAt === ik.length && boxes.length, 'Incomplete OGF collision data');
  return boxes;
}

export function repairMeshes(config, meshRoots) {
  const models = new Map();
  const names = /\[zm_home_(\w+)\]:physic_object\s*\r?\nvisual\s*=\s*([^\r\n]+)/g;
  for (const [, kind, path] of config.matchAll(names)) {
    const file = meshRoots.map(root => join(root, ...path.trim().split('\\'))).find(existsSync);
    assert(file, `Missing stock repair mesh ${path}`);
    models.set(kind, boneBoxes(readFileSync(file)));
  }
  assert(models.size, 'No repair models in config');
  return models;
}

export function intersectsBox(start, end, half) {
  let enter = 0, leave = 1;
  for (let axis = 0; axis < 3; axis++) {
    const from = start[axis], delta = end[axis] - from;
    if (Math.abs(delta) < 1e-8) {
      if (Math.abs(from) > half[axis]) return false;
      continue;
    }
    const a = (-half[axis] - from) / delta, b = (half[axis] - from) / delta;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
    if (enter > leave) return false;
  }
  return enter < 1 && leave > 0;
}

export function panelCollision(repairs, models) {
  const shapes = repairs.flatMap(([kind, x, y, z, yaw, bank]) => {
    const h = deg(yaw), b = deg(bank), c = Math.cos(h), s = Math.sin(h);
    const frame = { origin: [x, y, z], axes: [
      [c*Math.cos(b), -Math.sin(b), s*Math.cos(b)],
      [c*Math.sin(b), Math.cos(b), s*Math.sin(b)],
      [-s, 0, c],
    ] };
    const boxes = models.get(kind);
    assert(boxes, `Unknown repair kind ${kind}`);
    return boxes.map(box => ({ ...box, frames: [frame, ...box.frames] }));
  });
  return (start, end, purpose) => shapes.some(shape => {
    // SF_NO_PICKABLE is a ray-pick flag; SF_NO_PHYSICS concerns blocking a body.
    if (shape.flags & (purpose === 'body' ? 4 : 1)) return false;
    const local = point => shape.frames.reduce(inverse, point);
    return intersectsBox(local(start), local(end), shape.half);
  });
}
