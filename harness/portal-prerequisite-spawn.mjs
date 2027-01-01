import { readSpawnProof } from './story-catalogue.mjs';

function demand(ok) {
  if (!ok) throw Error('Malformed stock portal prerequisite spawn data');
}

function chunks(bytes) {
  demand(Buffer.isBuffer(bytes));
  const result = new Map();
  for (let at = 0; at < bytes.length;) {
    demand(at + 8 <= bytes.length);
    const id = bytes.readUInt32LE(at), end = at + 8 + bytes.readUInt32LE(at + 4);
    demand(end <= bytes.length && !result.has(id));
    result.set(id, bytes.subarray(at + 8, end));
    at = end;
  }
  return result;
}

function stringZ(bytes, at, limit) {
  const end = bytes.indexOf(0, at);
  demand(end >= at && end - at <= limit);
  return [bytes.toString('latin1', at, end), end + 1];
}

export function parsePortalLogic(text) {
  const result = [];
  let section;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.split(';', 1)[0].trim();
    const header = /^\[([^\]]+)\]/.exec(line);
    if (header) section = header[1];
    else if (section && line) {
      const match = /^([\w@]+)\s*=\s*(.+)$/.exec(line);
      if (match) result.push({ section, key: match[1], value: match[2].trim(), line: index + 1 });
    }
  }
  return result;
}

export function readPortalPrerequisiteSpawn(bytes, pathNames) {
  const { levelForVertex, placements } = readSpawnProof(bytes);
  const root = chunks(bytes);
  const objects = chunks(chunks(root.get(1)).get(1));
  const portals = [], paths = new Map();
  for (const [objectId, object] of objects) {
    const packet = chunks(chunks(object).get(1)).get(0);
    const [section, nameAt] = stringZ(packet, 4, 256);
    if (!['space_restrictor', 'level_changer', 'script_zone', 'physic_object', 'physic_destroyable_object'].includes(section)) continue;
    const [name, header] = stringZ(packet, nameAt, 256);
    demand(header + 48 <= packet.length && packet.readUInt16LE(header + 36) === 128);
    const spawnIdAt = header + 44 + packet.readUInt16LE(header + 42);
    const state = spawnIdAt + 4;
    demand(state + 19 <= packet.length);
    const [custom] = stringZ(packet, state + 18, 65535);
    const fields = parsePortalLogic(custom);
    const lookup = (group, key) => fields.find(row => row.section === group && row.key === key)?.value;
    const position = header + 2;
    portals.push({ objectId, spawnId: packet.readUInt16LE(spawnIdAt), section, name,
      level: levelForVertex(packet.readUInt16LE(state)), x: packet.readFloatLE(position), y: packet.readFloatLE(position + 4),
      z: packet.readFloatLE(position + 8), storyId: lookup('story_object', 'story_id'), config: lookup('logic', 'cfg'), fields });
  }
  const pathEntries = chunks(chunks(root.get(3)).get(1));
  for (const path of pathEntries.values()) {
    const entry = chunks(path);
    const [name] = stringZ(entry.get(0), 0, 256);
    if (!pathNames.has(name)) continue;
    const first = chunks(chunks(entry.get(1)).get(1)).get(0);
    if (!first) continue;
    const point = chunks(first).get(1);
    const at = stringZ(point, 0, 256)[1];
    demand(at + 22 === point.length);
    const gameVertexId = point.readUInt16LE(at + 20);
    const evidence = { level: levelForVertex(gameVertexId), x: point.readFloatLE(at), y: point.readFloatLE(at + 4),
      z: point.readFloatLE(at + 8), levelVertexId: point.readUInt32LE(at + 16), gameVertexId };
    paths.set(name, [...paths.get(name) ?? [], evidence]);
  }
  return { portals, paths, placements };
}
