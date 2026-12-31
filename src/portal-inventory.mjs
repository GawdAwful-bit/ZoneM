import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { parsePortals } from './portals.mjs';

const levelName = /^[a-z0-9_]{1,64}$/;
const spawnHash = '9c28aba407bdf31fb731f702623560ac8071276539ef99911d8b45df74de107b';
const sectionsHash = '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010';

function demand(condition, message) {
  if (!condition) throw Error(message);
}

class Reader {
  at = 0;

  constructor(bytes) { this.bytes = bytes; }

  get remaining() { return this.bytes.length - this.at; }

  take(length) {
    demand(Number.isSafeInteger(length) && length >= 0 && length <= this.remaining, 'Truncated portal inventory data');
    const start = this.at;
    this.at += length;
    return this.bytes.subarray(start, this.at);
  }

  u8() { return this.take(1)[0]; }
  u16() { return this.take(2).readUInt16LE(); }
  u32() { return this.take(4).readUInt32LE(); }

  float() {
    const value = this.take(4).readFloatLE();
    demand(Number.isFinite(value) && Math.abs(value) <= 100000, 'Invalid portal inventory numeric field');
    return value;
  }

  vector() { return { x: this.float(), y: this.float(), z: this.float() }; }

  string(limit = 256) {
    const length = this.bytes.subarray(this.at, this.at + limit + 1).indexOf(0);
    demand(length >= 0, 'Unterminated portal inventory string');
    const result = this.take(length).toString('latin1');
    this.take(1);
    return result;
  }

  exact() { demand(!this.remaining, 'Unexpected portal inventory trailing data'); }
}

function chunks(bytes) {
  demand(Buffer.isBuffer(bytes), 'Missing portal inventory chunk');
  const reader = new Reader(bytes);
  const result = new Map();
  while (reader.remaining) {
    const id = reader.u32();
    demand(!result.has(id) && result.size < 65536, 'Duplicate or excessive portal inventory chunks');
    result.set(id, reader.take(reader.u32()));
  }
  return result;
}

function readGraph(bytes) {
  const reader = new Reader(bytes ?? Buffer.alloc(0));
  demand(reader.u8() === 10, 'Expected game graph version 10');
  const vertexCount = reader.u16(), edges = reader.u32(), deaths = reader.u32();
  const guid = reader.take(16);
  const mapCount = reader.u8();
  demand(vertexCount && mapCount, 'Empty portal game graph');
  const maps = new Map(), names = new Set(), byGuid = new Map();
  for (let i = 0; i < mapCount; i++) {
    const name = reader.string(64);
    reader.vector();
    const id = reader.u8();
    reader.string();
    const graphGuid = reader.take(16).toString('hex');
    demand(levelName.test(name) && !maps.has(id) && !byGuid.has(graphGuid) && !names.has(name), 'Duplicate or invalid portal map');
    const map = { name, graphGuid };
    maps.set(id, map);
    names.add(name);
    byGuid.set(graphGuid, map);
  }
  const vertices = reader.take(vertexCount * 42);
  reader.take(edges * 6 + deaths * 20);
  while (reader.remaining) {
    const table = new Reader(reader.take(reader.u32() - 4));
    demand(table.u32() === 10, 'Expected cross table version 10');
    const nodes = table.u32(), games = table.u32();
    const map = byGuid.get(table.take(16).toString('hex'));
    demand(map && !map.cells && nodes && games > 0 && games <= vertexCount && table.take(16).equals(guid),
      'Invalid cross table identity or counts');
    map.cells = table.take(nodes * 6);
    table.exact();
  }
  demand([...maps.values()].every(({ cells }) => cells?.length), 'Missing portal cross table');
  function locate(gvid, lvid) {
    const map = gvid < vertexCount ? maps.get(vertices[gvid * 42 + 24]) : undefined;
    if (!map) return { level: null, pair: 'invalid-game-vertex' };
    if (lvid >= map.cells.length / 6) return { level: map.name, pair: 'invalid-level-vertex' };
    return { level: map.name, pair: map.cells.readUInt16LE(lvid * 6) === gvid ? 'exact' : 'same-map' };
  }
  const levels = Object.fromEntries([...maps.values()].map(({ name, graphGuid, cells }) =>
    [name, { graphGuid, nodes: cells.length / 6 }]));
  return { levels, locate };
}

function point(reader, graph) {
  const gameVertexId = reader.u16(), levelVertexId = reader.u32();
  return { ...graph.locate(gameVertexId, levelVertexId), levelVertexId, gameVertexId, ...reader.vector() };
}

function inventory(root, graph) {
  const objects = chunks(chunks(root.get(1)).get(1));
  const records = [];
  for (const [objectId, object] of objects) {
    const data = chunks(chunks(object).get(1));
    // Spawn packet chunk zero contains a length word, the packet type, then the section.
    const reader = new Reader(data.get(0) ?? Buffer.alloc(0));
    demand(reader.u16() === reader.remaining && reader.u16() === 1, 'Invalid portal spawn packet');
    if (reader.string() !== 'level_changer') continue;
    const name = reader.string(128);
    reader.take(2);
    const position = reader.vector();
    reader.vector();
    reader.take(10);
    demand(reader.u16() === 128, 'Expected version 128 level changer');
    reader.take(4);
    reader.take(reader.u16());
    const spawnId = reader.u16();
    const state = new Reader(reader.take(reader.u16() - 2));
    reader.exact();
    const gameVertexId = state.u16();
    state.take(8);
    const levelVertexId = state.u32();
    state.take(4);
    const custom = state.string(65535);
    state.take(8);
    const shapes = { boxes: 0, spheres: 0 };
    const shapeCount = state.u8();
    for (let i = 0; i < shapeCount; i++) {
      const type = state.u8();
      if (type === 0) {
        state.vector();
        demand(state.float() >= 0, 'Negative portal sphere radius');
        shapes.spheres++;
      } else {
        demand(type === 1, 'Unsupported portal trigger shape');
        for (let field = 0; field < 4; field++) state.vector();
        shapes.boxes++;
      }
    }
    state.u8();
    const arrival = point(state, graph);
    const angles = state.vector();
    const target = state.string(64), graphPoint = state.string();
    const silent = state.u8(), enabled = state.u8();
    demand(silent <= 1 && enabled <= 1, 'Invalid portal transition flags');
    state.string();
    state.u16();
    state.exact();
    const source = { ...graph.locate(gameVertexId, levelVertexId), levelVertexId, gameVertexId, ...position };
    const rejectPath = /^\[pt_move_if_reject\]\s*\r?\n\s*path\s*=\s*([\w-]+)\s*$/m.exec(custom)?.[1] ?? null;
    records.push({ objectId, spawnId, name, source, arrival, target, graphPoint, angles, shapes, rejectPath,
      silent: !!silent, serializedEnabled: !!enabled });
  }
  return records;
}

export function nativePortalStatus(record) {
  const { source, arrival, target, shapes, serializedEnabled } = record;
  if (!serializedEnabled) return 'serialized-disabled';
  if (!shapes.spheres && !shapes.boxes) return 'no-trigger-shape';
  if (!source.level || source.pair === 'invalid-level-vertex') return 'invalid-source-pair';
  if (arrival.level !== target || !arrival.level) return 'target-map-mismatch';
  if (arrival.pair !== 'exact') return 'invalid-arrival-pair';
  return source.level === target ? 'same-map' : 'cross-map';
}

export function parsePortalInventory(spawn, sections) {
  const root = chunks(spawn);
  const graph = readGraph(root.get(4));
  const catalogue = parsePortals(spawn, sections, { levels: Object.keys(graph.levels) });
  const native = inventory(root, graph);
  const ids = new Map();
  for (const record of native) {
    const key = `${record.spawnId}/${record.name}/${record.source.level}`;
    demand(!ids.has(key), 'Duplicate native portal identity');
    record.status = nativePortalStatus(record);
    record.routes = [];
    ids.set(key, record);
  }
  for (const route of catalogue.routes) {
    const record = ids.get(`${route.spawnId}/${route.changer}/${route.from}`);
    demand(record?.status === 'cross-map' && route.to === record.target &&
      ['x', 'y', 'z', 'gameVertexId', 'levelVertexId'].every((key) => route.arrival[key] === record.arrival[key]),
    `Production portal differs from the native inventory: ${route.id}`);
    record.routes.push(route.id);
  }
  const routeIds = new Set(catalogue.routes.map(({ id }) => id));
  const omittedSections = [...sections.matchAll(/^\s*\[([\w-]+)\]\s*(?:;[^\r\n]*)?$/gm)]
    .map(([, name]) => name).filter((name) => !routeIds.has(name));
  return { levels: graph.levels, catalogue, native, omittedSections };
}

function readPinned(path, maximum, expected) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    demand(stat.isFile() && stat.size > 0 && stat.size <= maximum, 'Invalid stock portal input size');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    demand(offset === bytes.length && !readSync(fd, Buffer.alloc(1), 0, 1, null) &&
      createHash('sha256').update(bytes).digest('hex') === expected,
      'Portal inventory requires pinned stock Anomaly 1.5.3 inputs');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function loadPortalInventory({ spawnPath, sectionsPath }) {
  const spawn = readPinned(spawnPath, 128 * 1024 ** 2, spawnHash);
  const sections = readPinned(sectionsPath, 128 * 1024, sectionsHash).toString('latin1');
  return parsePortalInventory(spawn, sections);
}
