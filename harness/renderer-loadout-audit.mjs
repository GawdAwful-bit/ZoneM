import { lstatSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

function chunks(bytes) {
  const result = new Map();
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw Error('Truncated OGF chunk header');
    const id = bytes.readUInt32LE(offset);
    const end = offset + 8 + bytes.readUInt32LE(offset + 4);
    if (end > bytes.length || result.has(id)) throw Error('Invalid OGF chunk');
    result.set(id, bytes.subarray(offset + 8, end));
    offset = end;
  }
  return result;
}

function stringAt(bytes, offset) {
  const end = bytes.indexOf(0, offset);
  if (end < 0) throw Error('Unterminated OGF string');
  return bytes.toString('latin1', offset, end).toLowerCase();
}

function boneNames(bytes) {
  if (!bytes || bytes.length < 4) throw Error('Expected an OGF skeleton');
  const count = bytes.readUInt32LE(0);
  if (count < 1 || count > 65534 || count * 62 > bytes.length - 4) throw Error('Invalid OGF bone count');
  const bones = [];
  let offset = 4;
  for (let i = 0; i < count; i++) {
    const name = stringAt(bytes, offset);
    offset += name.length + 1;
    const parent = stringAt(bytes, offset);
    offset += parent.length + 61;
    bones.push({ name, parent });
  }
  if (offset !== bytes.length) throw Error('Unexpected OGF bone data');
  return bones;
}

function motionReferences(model) {
  const refs = model.get(24);
  if (!refs && !model.has(19)) return [];
  if (!refs) return stringAt(model.get(19), 0).split(/,\s*/);
  const count = refs.readUInt32LE(0);
  if (count > 64) throw Error('Invalid OGF motion reference count');
  let at = 4;
  return Array.from({ length: count }, () => {
    const name = stringAt(refs, at);
    at += name.length + 1;
    return name;
  });
}

const isAddonTexture = (texture) => /^wpn_addon_(scope_|sil_|grenade_launcher)/.test(texture);

function skinEvidence(model, bones, inspectSurfaces) {
  const entries = [];
  for (const child of chunks(model.get(9) ?? Buffer.alloc(0)).values()) {
    const data = chunks(child);
    if (!data.has(2)) {
      if (inspectSurfaces) throw Error('Unverified weapon material');
      continue;
    }
    const texture = stringAt(data.get(2), 0).split('\\').at(-1);
    if (!inspectSurfaces && !isAddonTexture(texture)) continue;
    const vertices = data.get(3);
    // The audited meshes use one-link skinned child vertices, 60 bytes each.
    if (!vertices || vertices.length < 8 || ![1, 0x12071980].includes(vertices.readUInt32LE(0)) ||
        vertices.length !== vertices.readUInt32LE(4) * 60 + 8) throw Error('Unverified weapon skin layout');
    const used = new Set();
    for (let at = 8; at < vertices.length; at += 60) {
      const bone = bones[vertices.readUInt32LE(at + 56)];
      if (!bone) throw Error('Invalid OGF skin bone');
      used.add(bone.name);
    }
    entries.push({ texture, bones: [...used].sort() });
  }
  return entries;
}

export function inspectModel(bytes, { inspectSurfaces = false } = {}) {
  const model = chunks(bytes);
  const header = model.get(1);
  if (!header || header[0] !== 4 || ![3, 10].includes(header[1])) throw Error('Expected a stock OGF v4 skeleton');
  const bones = boneNames(model.get(13));
  const animated = header[1] === 3;
  const surfaces = animated ? [] : skinEvidence(model, bones, inspectSurfaces);
  return { type: header[1], boneCount: bones.length,
    bones: animated ? bones.filter(({ name }) => ['bip01_r_finger1', 'bip01_r_finger11', 'bip01_head'].includes(name)) : bones,
    motions: motionReferences(model),
    addonGeometry: inspectSurfaces ? surfaces.filter(({ texture }) => isAddonTexture(texture)) : surfaces,
    ...(inspectSurfaces && { surfaces }) };
}

if (import.meta.main) {
  try {
    const paths = process.argv.slice(2);
    if (!paths.length) throw Error('Supply one or more privately extracted stock .ogf paths');
    const models = paths.map((path) => {
      const stat = lstatSync(path);
      if (!/\.ogf$/i.test(path) || !stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error('Invalid OGF input');
      return { filename: basename(path), ...inspectModel(readFileSync(path)) };
    });
    console.log(JSON.stringify(models, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
