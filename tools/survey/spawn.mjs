import { readFileSync } from "node:fs";

const UNKNOWN_MAP = "unknown";
const GRAPH_VERSION = 10;
const SPAWN_PACKET_VERSION = 128;
const GRAPH_VERTEX_SIZE = 42;

function requireFormat(valid, context) {
  if (!valid) throw new Error(`Invalid or unsupported Anomaly spawn: ${context}`);
}

function chunks(data, context, expectedCount) {
  const byId = new Map();
  for (let offset = 0; offset < data.length;) {
    requireFormat(offset + 8 <= data.length, `truncated ${context} chunk header`);
    const id = data.readUInt32LE(offset);
    const end = offset + 8 + data.readUInt32LE(offset + 4);
    requireFormat(end <= data.length, `truncated ${context} chunk ${id}`);
    requireFormat(!byId.has(id), `duplicate ${context} chunk ${id}`);
    byId.set(id, data.subarray(offset + 8, end));
    offset = end;
  }
  requireFormat(expectedCount === undefined || byId.size === expectedCount, `bad ${context} count`);
  return id => {
    const chunk = byId.get(id);
    requireFormat(chunk !== undefined, `missing ${context} chunk ${id}`);
    return chunk;
  };
}

function records(data, context, read) {
  const chunk = chunks(data, context);
  const countData = chunk(0);
  const entries = chunk(1);
  requireFormat(countData.length === 4, `bad ${context} count field`);
  const count = countData.readUInt32LE(0);
  const entry = chunks(entries, `${context} entries`, count);
  return Array.from({ length: count }, (_, index) => read(entry(index), index));
}

function stringZ(data, start, context) {
  const end = data.indexOf(0, start);
  requireFormat(end >= start, `unterminated ${context} string`);
  return { value: data.toString("latin1", start, end), next: end + 1 };
}

function position(data, offset, context) {
  requireFormat(offset + 12 <= data.length, `truncated ${context} position`);
  const point = [0, 4, 8].map(field => data.readFloatLE(offset + field));
  requireFormat(point.every(Number.isFinite), `non-finite ${context} position`);
  return point;
}

function readGameGraph(data) {
  // Packed CGameGraph header, SLevel records, then packed CVertex records.
  requireFormat(data.length >= 28 && data[0] === GRAPH_VERSION, "game graph version or header");
  const vertexCount = data.readUInt16LE(1);
  const levelCount = data[27];
  const levels = new Map();
  const maps = new Set();
  let offset = 28;
  for (let index = 0; index < levelCount; index++) {
    const { value: name, next } = stringZ(data, offset, "level name");
    offset = next + 12; // Offset vector.
    requireFormat(offset < data.length && name, "level header");
    const id = data[offset++];
    requireFormat(!levels.has(id) && !maps.has(name), `duplicate level ${name} (${id})`);
    levels.set(id, name);
    maps.add(name);
    offset = stringZ(data, offset, "level section").next + 16; // GUID.
  }
  requireFormat(offset + GRAPH_VERTEX_SIZE * vertexCount <= data.length, "truncated game graph vertices");

  const vertexMaps = Array.from({ length: vertexCount }, (_, index) =>
    levels.get(data[offset + GRAPH_VERTEX_SIZE * index + 24]));
  return { maps: [...maps], mapOf: id => vertexMaps[id] ?? UNKNOWN_MAP };
}

function readObject(data, index, mapOf) {
  const object = chunks(data, `object ${index}`);
  const packet = chunks(object(1), `object ${index} packets`)(0);
  // Graph object envelope stores the NET_Packet length, then M_SPAWN.
  requireFormat(packet.length >= 4 && packet.readUInt16LE(0) === packet.length - 2 &&
    packet.readUInt16LE(2) === 1, `object ${index} spawn packet`);
  const section = stringZ(packet, 4, "object section");
  requireFormat(section.value.length > 0, `object ${index} missing section`);
  const name = stringZ(packet, section.next, "object name");
  const start = name.next;
  const context = `object ${index} (${name.value || section.value})`;
  requireFormat(start + 44 <= packet.length, `truncated ${context} header`);
  const flags = packet.readUInt16LE(start + 34);
  const version = packet.readUInt16LE(start + 36);
  requireFormat((flags & 0x20) !== 0 && version === SPAWN_PACKET_VERSION, `${context} spawn version ${version}`);
  // Client data follows the fixed header. The spawn ID and state size precede the ALife state.
  const stateSizeOffset = start + 46 + packet.readUInt16LE(start + 42);
  requireFormat(stateSizeOffset + 4 <= packet.length, `truncated ${context} ALife state`);
  const stateSize = packet.readUInt16LE(stateSizeOffset);
  requireFormat(stateSize >= 4 && stateSizeOffset + stateSize === packet.length, `${context} ALife state length`);
  return {
    map: mapOf(packet.readUInt16LE(stateSizeOffset + 2)),
    section: section.value,
    name: name.value,
    pos: position(packet, start + 2, context),
  };
}

function readPath(data, index, mapOf) {
  const path = chunks(data, `path ${index}`);
  const name = stringZ(path(0), 0, "path name").value;
  requireFormat(name.length > 0, `path ${index} missing name`);
  const pointsByMap = new Map();
  records(path(1), `waypoints in ${name}`, (waypoint, pointIndex) => {
    const packet = chunks(waypoint, `waypoint ${pointIndex} in ${name}`)(1);
    const { next } = stringZ(packet, 0, "waypoint name");
    requireFormat(next + 22 === packet.length, `waypoint ${pointIndex} data size in ${name}`);
    const pos = position(packet, next, `waypoint ${pointIndex} in ${name}`);
    // The engine leaves the game vertex unset for points without a level vertex.
    const hasLevelVertex = packet.readUInt32LE(next + 16) !== 0xffffffff;
    const map = hasLevelVertex ? mapOf(packet.readUInt16LE(next + 20)) : UNKNOWN_MAP;
    if (!pointsByMap.has(map)) pointsByMap.set(map, []);
    pointsByMap.get(map).push(pos);
  });
  if (!pointsByMap.size) pointsByMap.set(UNKNOWN_MAP, []);
  return [...pointsByMap].map(([map, points]) => ({ map, name, points }));
}

/**
 * Read an unpacked stock Anomaly all.spawn. Unknown map associations use "unknown".
 * A path with points from multiple maps produces one record per map under the same name.
 * Points retain their stored vertex order within each record.
 */
export function spawn(file) {
  const chunk = chunks(readFileSync(file), "all.spawn");
  const header = chunk(0);
  requireFormat(header.length >= 4 && header.readUInt32LE(0) === GRAPH_VERSION, "all.spawn version or header");
  const { maps, mapOf } = readGameGraph(chunk(4));
  const objects = records(chunk(1), "objects", (data, index) => readObject(data, index, mapOf));
  const paths = records(chunk(3), "paths", (data, index) => readPath(data, index, mapOf)).flat();
  return { maps, objects, paths };
}
