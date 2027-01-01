import { createHash } from 'node:crypto';
import { openSync, closeSync, fstatSync, readSync } from 'node:fs';

const STOCK_SPAWN = '9c28aba407bdf31fb731f702623560ac8071276539ef99911d8b45df74de107b';
const STOCK_SECTIONS = '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010';
const MAX_SPAWN = 128 * 1024 * 1024;
const MAX_SECTIONS = 128 * 1024;
const MAX_CHUNKS = 65536;
const MAX_POSITION = 100000;
const SOURCE_RADIUS = 18;
const SOURCE_CONTACT_MARGIN = 2;
const HANDOFF_RADIUS = 2;
const UNLINKED_RADIUS = 6;
const RECOVERY_RADIUS = 8;
const RECOVERY_HEIGHT = 1;
const RECOVERY_PAIR = ['esc_space_restrictor_to_garbage_1', 'gar_space_restrictor_to_escape_1'];
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;
const levelName = /^[a-z0-9_]{1,64}$/;

class Reader {
  constructor(bytes, context) {
    this.bytes = bytes;
    this.context = context;
    this.at = 0;
  }

  get left() { return this.bytes.length - this.at; }

  fail(reason) { throw Error(`${this.context}: ${reason}`); }

  take(size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.left) this.fail('invalid size or truncated data');
    const start = this.at;
    this.at += size;
    return this.bytes.subarray(start, this.at);
  }

  skip(size) { this.take(size); }
  u8() { return this.take(1)[0]; }
  u16() { return this.take(2).readUInt16LE(); }
  u32() { return this.take(4).readUInt32LE(); }
  guid() { return this.take(16).toString('hex'); }

  float() {
    const value = this.take(4).readFloatLE();
    if (!Number.isFinite(value) || Math.abs(value) > MAX_POSITION) this.fail('invalid numeric field');
    return value;
  }

  vector() { return { x: this.float(), y: this.float(), z: this.float() }; }

  string(limit = 256) {
    const offset = this.bytes.subarray(this.at, this.at + limit + 1).indexOf(0);
    if (offset === -1) this.fail('invalid terminated string');
    const end = this.at + offset;
    const value = this.bytes.toString('latin1', this.at, end);
    this.at = end + 1;
    return value;
  }

  exact() { if (this.left) this.fail('unexpected trailing data'); }
}

function chunks(bytes, context) {
  const reader = new Reader(bytes, context);
  const found = new Map();
  while (reader.left) {
    const id = reader.u32();
    const size = reader.u32();
    if (found.size >= MAX_CHUNKS || found.has(id)) reader.fail('duplicate or too many chunks');
    found.set(id, reader.take(size));
  }
  return found;
}

function chunk(list, id, context) {
  const bytes = list.get(id);
  if (!bytes) throw Error(`${context}: missing chunk ${id}`);
  return bytes;
}

function gameGraph(bytes) {
  const reader = new Reader(bytes, 'game graph');
  if (reader.u8() !== 10) reader.fail('expected graph version 10');
  const vertexCount = reader.u16();
  const edgeCount = reader.u32();
  const deathCount = reader.u32();
  const guid = reader.guid();
  const levelCount = reader.u8();
  if (!vertexCount || !levelCount) reader.fail('empty graph');
  const byId = new Map();
  const byName = new Map();
  const byGuid = new Map();
  for (let i = 0; i < levelCount; i++) {
    const name = reader.string(64);
    reader.vector();
    const id = reader.u8();
    reader.string();
    const levelGuid = reader.guid();
    if (!levelName.test(name) || byId.has(id) || byName.has(name) || byGuid.has(levelGuid)) {
      reader.fail('duplicate or invalid level');
    }
    const map = { name, id };
    byId.set(id, map);
    byName.set(name, map);
    byGuid.set(levelGuid, map);
  }
  const vertices = reader.take(vertexCount * 42);
  reader.skip(edgeCount * 6 + deathCount * 20);
  while (reader.left) {
    const size = reader.u32();
    const table = new Reader(reader.take(size - 4), 'level cross table');
    if (table.u32() !== 10) table.fail('expected version 10');
    const count = table.u32();
    const localGames = table.u32();
    const map = byGuid.get(table.guid());
    if (!map || map.cells || table.guid() !== guid || !count || !localGames || localGames > vertexCount) {
      table.fail('invalid graph identity or counts');
    }
    map.cells = table.take(count * 6);
    table.exact();
  }
  for (const map of byId.values()) if (!map.cells) reader.fail(`missing cross table for ${map.name}`);

  function locate(gameVertexId, levelVertexId, exact = false) {
    if (gameVertexId >= vertexCount) return undefined;
    const map = byId.get(vertices[gameVertexId * 42 + 24]);
    if (!map || levelVertexId >= map.cells.length / 6) return undefined;
    if (exact && map.cells.readUInt16LE(levelVertexId * 6) !== gameVertexId) return undefined;
    return map.name;
  }
  return { byName, locate };
}

function iniSections(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_SECTIONS) throw Error('Invalid portal sections file size');
  const found = new Map();
  let section;
  for (const [index, original] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = original.split(';', 1)[0].trim();
    if (!line) continue;
    const header = /^\[([a-zA-Z0-9_-]{1,128})\]$/.exec(line);
    if (header) {
      if (found.has(header[1])) throw Error(`Duplicate portal section at line ${index + 1}`);
      section = new Map();
      found.set(header[1], section);
      continue;
    }
    const entry = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!entry || !section || section.has(entry[1])) throw Error(`Invalid portal setting at line ${index + 1}`);
    section.set(entry[1], entry[2]);
  }
  return found;
}

function readShapes(reader) {
  const count = reader.u8();
  const shapes = [];
  let reach = 0;
  for (let i = 0; i < count; i++) {
    const type = reader.u8();
    if (type === 0) {
      const offset = reader.vector();
      const radius = reader.float();
      if (radius < 0) reader.fail('negative shape radius');
      reach = Math.max(reach, norm(offset) + radius);
      shapes.push({ offset, radius });
    } else if (type === 1) {
      const a = reader.vector(), b = reader.vector(), c = reader.vector();
      const offset = reader.vector();
      const corners = [1, -1].flatMap((s) => [1, -1].map((t) =>
        Math.hypot(a.x + s * b.x + t * c.x, a.y + s * b.y + t * c.y, a.z + s * b.z + t * c.z)));
      reach = Math.max(reach, norm(offset) + Math.max(...corners) / 2);
      const planes = [plane(a, b, c), plane(b, c, a), plane(c, a, b)];
      if (planes.every(Boolean)) shapes.push({ offset, planes });
    } else {
      reader.fail('unsupported shape');
    }
  }
  return { reach, shapes };
}

const norm = ({ x, y, z }) => Math.hypot(x, y, z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const difference = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

function plane(axis, a, b) {
  const cross = { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
  const length = norm(cross);
  if (!length) return;
  const normal = { x: cross.x / length, y: cross.y / length, z: cross.z / length };
  const half = Math.abs(dot(axis, normal)) / 2;
  if (half > 1e-6) return { normal, half };
}

function contactVolume(origin, angles, shapes) {
  // Invert the spawn object's orthonormal setXYZ rotation by transposing
  // its basis. Shape offsets and box planes are stored in that local frame.
  const sh = Math.sin(angles.y), ch = Math.cos(angles.y);
  const sp = Math.sin(angles.x), cp = Math.cos(angles.x);
  const sb = Math.sin(angles.z), cb = Math.cos(angles.z);
  const i = { x: ch * cb - sp * sh * sb, y: -cp * sb, z: sp * ch * sb + sh * cb };
  const j = { x: sp * sh * cb + ch * sb, y: cp * cb, z: sh * sb - sp * ch * cb };
  const k = { x: -cp * sh, y: sp, z: cp * ch };
  return (pose) => {
    const delta = difference(pose, origin);
    const point = { x: dot(delta, i), y: dot(delta, j), z: dot(delta, k) };
    return shapes.some(({ offset, planes, radius }) => {
      const rel = difference(point, offset);
      return planes ? planes.every(({ normal, half }) => Math.abs(dot(rel, normal)) <= half + SOURCE_CONTACT_MARGIN)
        : norm(rel) <= radius + SOURCE_CONTACT_MARGIN;
    });
  };
}

function readSpawns(bytes, settings, graph, levels) {
  const outer = chunks(bytes, 'spawns');
  const objects = chunks(chunk(outer, 1, 'spawns'), 'spawn objects');
  const native = [];
  const prompts = new Map();
  for (const object of objects.values()) {
    const info = chunks(object, 'spawn object');
    const data = chunks(chunk(info, 1, 'spawn object'), 'spawn data');
    const reader = new Reader(chunk(data, 0, 'spawn data'), 'spawn packet');
    const length = reader.u16();
    if (length !== reader.left || reader.u16() !== 1) reader.fail('invalid spawn framing');
    const section = reader.string();
    if (section !== 'level_changer' && section !== 'space_restrictor') continue;
    const name = reader.string();
    if (section === 'space_restrictor' && !settings.has(name)) continue;
    if (!identifier.test(name)) reader.fail('invalid entity name');
    reader.skip(2);
    const position = reader.vector();
    const rotation = reader.vector();
    reader.skip(10);
    const version = reader.u16();
    if (version !== 128) reader.fail('expected spawn packet version 128');
    reader.skip(4);
    reader.skip(reader.u16());
    const spawnId = reader.u16();
    const state = new Reader(reader.take(reader.u16() - 2), `${name} state`);
    reader.exact();
    const gameVertexId = state.u16();
    state.skip(8);
    const levelVertexId = state.u32();
    state.skip(4);
    const custom = state.string(65535);
    state.skip(8);
    const { reach, shapes } = readShapes(state);
    state.u8();
    const from = graph.locate(gameVertexId, levelVertexId);
    if (!levels.has(from) || !reach || !shapes.length) continue;
    const here = { level: from, ...position, levelVertexId, gameVertexId };
    const contact = contactVolume(here, rotation, shapes);
    if (section === 'space_restrictor') {
      if (!prompts.has(name)) prompts.set(name, []);
      prompts.get(name).push({ here, contact });
      continue;
    }

    const arrivalGame = state.u16();
    const arrivalLevel = state.u32();
    const arrivalPosition = state.vector();
    const angles = state.vector();
    const to = state.string(64);
    const graphPoint = state.string();
    const silent = state.u8();
    const enabled = state.u8();
    state.string();
    state.u16();
    state.exact();
    if (silent > 1 || enabled > 1) state.fail('invalid transition flags');
    const available = !!enabled && levels.has(to) && to !== from && graph.locate(arrivalGame, arrivalLevel, true) === to;
    const reject = /^\[pt_move_if_reject\]\s*\r?\n\s*path\s*=\s*([a-zA-Z0-9_-]{1,128})\s*$/m.exec(custom)?.[1];
    const yaw = Math.atan2(Math.sin(angles.y), Math.cos(angles.y));
    native.push({
      name, spawnId, from, to, here, reach, reject, silent: !!silent, graphPoint, available, contact,
      arrival: { level: to, ...arrivalPosition, levelVertexId: arrivalLevel, gameVertexId: arrivalGame, yaw },
    });
  }
  return { native, prompts };
}

function readPaths(bytes, wanted, graph) {
  const outer = chunks(bytes, 'patrol paths');
  const paths = chunks(chunk(outer, 1, 'patrol paths'), 'path entries');
  const found = new Map();
  for (const value of paths.values()) {
    const item = chunks(value, 'path');
    const title = new Reader(chunk(item, 0, 'path'), 'path name');
    const name = title.string();
    title.exact();
    if (!wanted.has(name)) continue;
    const graphChunks = chunks(chunk(item, 1, 'path'), `${name} graph`);
    const vertices = chunks(chunk(graphChunks, 1, name), `${name} vertices`);
    const vertex = chunks(chunk(vertices, 0, name), `${name} point zero`);
    const reader = new Reader(chunk(vertex, 1, name), `${name} waypoint`);
    reader.string();
    const position = reader.vector();
    reader.u32();
    const levelVertexId = reader.u32();
    const gameVertexId = reader.u16();
    reader.exact();
    const level = graph.locate(gameVertexId, levelVertexId, true);
    if (!level) continue;
    if (!found.has(name)) found.set(name, []);
    found.get(name).push({ level, ...position, levelVertexId, gameVertexId });
  }
  return found;
}

function buildRoutes(settings, spawns, paths) {
  const routes = [];
  const contacts = new Map();
  for (const [id, section] of settings) {
    const prompts = spawns.prompts.get(id) ?? [];
    const handoffs = paths.get(section.get('path')) ?? [];
    const pairs = prompts.flatMap((prompt) => handoffs.filter((p) => p.level === prompt.here.level).map((p) => [prompt, p]));
    if (pairs.length !== 1) continue;
    const [{ here: trigger, contact }, handoff] = pairs[0];
    const sameMap = spawns.native.filter((native) => native.from === trigger.level);
    const linked = sameMap.filter((native) => native.reject && native.reject === section.get('reject_path'));
    // The stock reject path disambiguates neighboring changers. When names differ, a
    // unique same-map geometric match still requires the authored point to be near the trigger.
    const candidates = (linked.length ? linked : sameMap).filter((native) => {
      const bound = native.reach + 1.25;
      return distance(handoff, native.here) <= (linked.length ? bound : Math.min(bound, UNLINKED_RADIUS));
    });
    if (candidates.length !== 1) continue;
    const native = candidates[0];
    if (!native.available) continue;
    const route = Object.freeze({
      id, changer: native.name, spawnId: native.spawnId, from: native.from, to: native.to,
      trigger: Object.freeze(trigger), handoff: Object.freeze(handoff), arrival: Object.freeze(native.arrival),
      nativeTrigger: Object.freeze(native.here), silent: native.silent, graphPoint: native.graphPoint,
    });
    routes.push(route);
    contacts.set(route, (pose) => contact(pose) || native.contact(pose));
  }
  return { routes: Object.freeze(routes), contacts };
}

function isPose(pose) {
  return pose && [pose.x, pose.y, pose.z].every((v) => Number.isFinite(v) && Math.abs(v) <= MAX_POSITION);
}

function catalogue(levels, { routes, contacts }) {
  const outgoing = new Map(levels.map((level) => [level, routes.filter((r) => r.from === level)]));
  const sourceDistance = (route, pose) => Math.min(distance(route.trigger, pose),
    distance(route.handoff, pose), distance(route.nativeTrigger, pose));
  // This is the reciprocal stock pair covered by the mixed travel staging lanes.
  const [out, back] = RECOVERY_PAIR.map((id) => routes.find((route) => route.id === id));
  const recovery = out?.from === 'l01_escape' && out.to === 'l02_garbage' && back?.from === out.to && back.to === out.from
    ? new Map([[out, back.arrival], [back, out.arrival]]) : new Map();
  function atRecovery(route, pose) {
    const anchor = recovery.get(route);
    return anchor && Math.abs(pose.y - anchor.y) <= RECOVERY_HEIGHT &&
      Math.hypot(pose.x - anchor.x, pose.z - anchor.z) <= RECOVERY_RADIUS;
  }
  return Object.freeze({
    levels: Object.freeze([...levels]),
    routes,
    destination(pose, level) {
      if (!isPose(pose) || !outgoing.has(pose.level) || !outgoing.has(level) || pose.level === level) return undefined;
      let selected;
      let best = Infinity;
      for (const route of outgoing.get(pose.level)) {
        if (route.to !== level) continue;
        const away = sourceDistance(route, pose);
        if (away <= SOURCE_RADIUS && away < best && (contacts.get(route)(pose) || atRecovery(route, pose))) {
          selected = route;
          best = away;
        }
      }
      return selected ? { ...selected.arrival } : undefined;
    },
    enteringChanger(pose, next) {
      if (!isPose(pose) || !isPose(next) || !outgoing.has(pose.level) ||
          (next.level !== undefined && next.level !== pose.level)) return false;
      return outgoing.get(pose.level).some((route) => sourceDistance(route, pose) <= SOURCE_RADIUS && contacts.get(route)(pose) &&
        distance(route.handoff, next) < HANDOFF_RADIUS);
    },
  });
}

export function parsePortals(spawn, sections, { levels } = {}) {
  if (!Buffer.isBuffer(spawn) || !spawn.length || spawn.length > MAX_SPAWN) throw Error('Invalid all.spawn size');
  if (!Array.isArray(levels) || !levels.length || levels.length > 255 ||
      levels.some((level) => typeof level !== 'string' || !levelName.test(level)) ||
      new Set(levels).size !== levels.length) throw Error('Provide distinct verified portal level names');
  const root = chunks(spawn, 'all.spawn');
  const graph = gameGraph(chunk(root, 4, 'all.spawn'));
  for (const level of levels) if (!graph.byName.has(level)) throw Error(`Unknown portal level ${level}`);
  const configured = new Map([...iniSections(sections)].filter(([, section]) => section.get('enable') === 'true' &&
    !section.has('position') && identifier.test(section.get('path') ?? '')));
  const permitted = new Set(levels);
  const spawns = readSpawns(chunk(root, 1, 'all.spawn'), configured, graph, permitted);
  const wanted = new Set([...configured.values()].map((section) => section.get('path')));
  const paths = readPaths(chunk(root, 3, 'all.spawn'), wanted, graph);
  return catalogue(levels, buildRoutes(configured, spawns, paths));
}

function readPinned(path, maximum, expected, label) {
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maximum) throw Error(`Invalid ${label} size`);
    const bytes = Buffer.alloc(info.size);
    let length = 0;
    while (length < bytes.length) {
      const received = readSync(fd, bytes, length, bytes.length - length, null);
      if (!received) break;
      length += received;
    }
    if (length !== bytes.length || readSync(fd, Buffer.alloc(1), 0, 1, null) ||
        createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw Error(`${label} does not match the pinned stock Anomaly 1.5.3 data`);
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function loadPortals({ spawnPath, sectionsPath, levels }) {
  const spawn = readPinned(spawnPath, MAX_SPAWN, STOCK_SPAWN, 'all.spawn');
  const sections = readPinned(sectionsPath, MAX_SECTIONS, STOCK_SECTIONS, 'sr_teleport_sections.ltx');
  return parsePortals(spawn, sections.toString('latin1'), { levels });
}

// Equivalent to ai().cross_table().vertex(lvid).game_vertex_id() on the
// stock map. Derive locally from the same pinned data as portal validation.
export function loadLevelCrossTable(spawnPath, level) {
  const spawn = readPinned(spawnPath, MAX_SPAWN, STOCK_SPAWN, 'all.spawn');
  const graph = gameGraph(chunk(chunks(spawn,'all.spawn'), 4, 'all.spawn'));
  const map = graph.byName.get(level);
  if (!map) throw Error('Unknown worker level');
  const cells = Buffer.alloc(map.cells.length / 3);
  for (let offset=0; offset<cells.length; offset+=2) {
    const id = map.cells.readUInt16LE(offset*3);
    if (graph.locate(id,offset/2)!==level) throw Error('Invalid worker cross table');
    cells.writeUInt16LE(id,offset);
  }
  return cells;
}
