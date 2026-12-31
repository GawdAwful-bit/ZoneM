import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadPortals } from '../src/portals.mjs';

const origin = 'l01_escape';
const auxiliary = new Set(['fake_start']);
const underground = /^(?:l\d+u_|jupiter_underground$|labx8$)/;
const levelName = /^[a-z0-9_]{1,64}$/;
const startsSha = '6d03e44fdd83231ca5c55ca951f3ee333fa1542201536766e13c3030a729582a';
const gatesSha = '0c5a22ef4fb146e7281bc7e8f3def89411c6a88c9c6ae9b0ed63e21aadd8385f';
const startupArchive = { size: 2120877, hash: 'c6bc4c57f18a34ebc5fd0b6b46ca485469e810b821609369ab1d5b4a0c07aba8' };
const preferred = new Set(['rookie_village', 'train_hangar', 'factory_complex', 'dasc_sawwill', 'hidden_base',
  'northern_factory', 'lodging_house', 'construction_site', 'military_base', 'sakharovs_bunker', 'sports_center',
  'brain_scorcher', 'red_forest_old_mine', 'cultural_center', 'power_station', 'l13_generators',
  'truck_cemetery_bandits_post', 'pole_stalker_village']);

function need(condition, message) {
  if (!condition) throw Error(message);
}

function pinned(path, hash, limit, size) {
  const stat = statSync(path);
  need(stat.isFile() && stat.size <= limit && (size === undefined || size === stat.size), `Unexpected file size for ${path}`);
  const bytes = readFileSync(path);
  need(bytes.length === stat.size && createHash('sha256').update(bytes).digest('hex') === hash,
    `Stock hash mismatch for ${path}`);
  return bytes;
}

// Read map inventory and cross tables from the pinned spawn. These tables also
// verify native starts, which are outside the production portal loader's API.
function readGraph(spawn) {
  let offset = 0;
  let graph;
  while (offset + 8 <= spawn.length) {
    const id = spawn.readUInt32LE(offset);
    const length = spawn.readUInt32LE(offset + 4);
    const end = offset + 8 + length;
    need(end <= spawn.length, 'Truncated all.spawn chunk');
    if (id === 4) {
      need(!graph, 'Duplicate embedded game graph');
      graph = spawn.subarray(offset + 8, end);
    }
    offset = end;
  }
  need(offset === spawn.length && graph?.length >= 28 && graph[0] === 10, 'Missing version 10 game graph');
  let at = 28;
  const string = () => {
    const end = graph.subarray(at, at + 129).indexOf(0);
    need(end >= 0, 'Unterminated game graph field');
    const value = graph.toString('ascii', at, at + end);
    at += end + 1;
    return value;
  };
  const levels = new Map();
  const byGuid = new Map();
  const byId = new Map();
  for (let i = 0; i < graph[27]; i++) {
    const name = string();
    const id = graph[at + 12];
    at += 13;
    string();
    const guid = graph.subarray(at, at + 16);
    at += 16;
    need(guid.length === 16 && levelName.test(name) && !levels.has(name) && !byId.has(id) &&
      !byGuid.has(guid.toString('hex')), 'Invalid game graph map identity');
    const level = { name, guid };
    levels.set(name, level);
    byId.set(id, level);
    byGuid.set(guid.toString('hex'), level);
  }
  const vertexCount = graph.readUInt16LE(1);
  const vertices = at;
  at += vertexCount * 42 + graph.readUInt32LE(3) * 6 + graph.readUInt32LE(7) * 20;
  while (at + 48 <= graph.length) {
    const end = at + graph.readUInt32LE(at);
    const count = graph.readUInt32LE(at + 8);
    const level = byGuid.get(graph.toString('hex', at + 16, at + 32));
    need(end === at + 48 + count * 6 && end <= graph.length && count > 0 && level && !level.cells &&
      graph.readUInt32LE(at + 4) === 10 && graph.subarray(at + 32, at + 48).equals(graph.subarray(11, 27)),
      'Invalid game graph cross table');
    level.cells = graph.subarray(at + 48, end);
    at = end;
  }
  need(at === graph.length && [...levels.values()].every(({ cells }) => cells), 'Missing game graph cross tables');
  return {
    levels,
    positionLevel(lvid, gvid) {
      if (!Number.isInteger(gvid) || gvid < 0 || gvid >= vertexCount || !Number.isInteger(lvid) || lvid < 0) return;
      const level = byId.get(graph[vertices + gvid * 42 + 24]);
      if (level && lvid < level.cells.length / 6 && level.cells.readUInt16LE(lvid * 6) === gvid) return level.name;
    },
  };
}

function sections(text) {
  const result = new Map();
  let values;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    if (!line) continue;
    const header = /^\[([\w-]+)\]$/.exec(line);
    if (header) {
      need(!result.has(header[1]), `Duplicate LTX section ${header[1]}`);
      values = new Map();
      result.set(header[1], values);
    } else {
      const field = /^(\w+)\s*=\s*(.*)$/.exec(line);
      need(field && values && !values.has(field[1]), `Invalid LTX line ${line}`);
      values.set(field[1], field[2]);
    }
  }
  return result;
}

function readStarts(text, graph) {
  const starts = [];
  const rejected = [];
  for (const [label, fields] of sections(text)) {
    if (label.endsWith('_start_locations')) continue;
    const keys = ['x', 'y', 'z', 'lvid', 'gvid'];
    need(keys.every((key) => fields.get(key)?.trim()), `Incomplete start section ${label}`);
    const [x, y, z, levelVertexId, gameVertexId] = keys.map((key) => Number(fields.get(key)));
    const level = graph.positionLevel(levelVertexId, gameVertexId);
    const pose = { level, x, y, z, levelVertexId, gameVertexId, yaw: 0 };
    if (level && [x, y, z].every((value) => Number.isFinite(value) && Math.abs(value) < 100000)) {
      starts.push({ label, pose });
    } else {
      rejected.push({ label, levelVertexId, gameVertexId, reason: 'invalid-coordinate-or-cross-table' });
    }
  }
  return { starts, rejected };
}

function readGates(text) {
  const defaults = /local routes_start = \{([\s\S]*?)^\}/m.exec(text)?.[1];
  const declared = /^routes = \{([\s\S]*?)^\}/m.exec(text)?.[1];
  need(defaults && declared, 'Missing stock route discovery tables');
  const pairsByGroup = new Map();
  for (const [, group, body] of defaults.matchAll(/^\s*(\w+)\s*=\s*\{([\s\S]*?)^\s*\},?$/gm)) {
    pairsByGroup.set(group, new Set([...body.matchAll(/\{"(\w+)","(\w+)"\}/g)]
      .map(([, first, second]) => [first, second].sort().join('/'))));
  }
  need(pairsByGroup.has('general'), 'Missing general stock route defaults');
  const byRoute = new Map();
  let source;
  for (const line of declared.split(/\r?\n/)) {
    const map = /^\s*\["(\w+)"\]\s*=\s*\{\s*$/.exec(line);
    if (map) source = map[1];
    const direction = /^\s*\["(\w+)"\]\s*=\s*\{(.*)\}/.exec(line);
    if (!direction) continue;
    const groups = [...pairsByGroup].filter(([, pairs]) => pairs.has([source, direction[1]].sort().join('/')))
      .map(([group]) => group);
    for (const [, id] of direction[2].matchAll(/"([\w-]+)"/g)) byRoute.set(id, groups);
  }
  return byRoute;
}

function geometryFiles(bytes, { guid, cells, name }) {
  const graphLength = 56 + 23 * (cells.length / 6);
  const graphs = [];
  for (let hit = bytes.indexOf(guid); hit !== -1; hit = bytes.indexOf(guid, hit + guid.length)) {
    const at = hit - 40;
    if (at >= 0 && bytes.readUInt32LE(at) === 10 && bytes.readUInt32LE(at + 4) === cells.length / 6 &&
      at + graphLength <= bytes.length) graphs.push(at);
  }
  need(graphs.length === 1, `Expected one stored level.ai matching graph GUID and count for ${name}`);
  // In the pinned archives the uncompressed map CFORM directly follows the AI
  // graph except in Outskirts (pripyat). Its verified archive has intervening data.
  const graphEnd = graphs[0] + graphLength;
  const offset = name === 'pripyat' ? 39230692 : graphEnd;
  need(offset + 36 <= bytes.length && bytes.readUInt32LE(offset) === 4,
    `Missing stored level.cform after level.ai for ${name}`);
  const vertices = bytes.readUInt32LE(offset + 4);
  const triangles = bytes.readUInt32LE(offset + 8);
  const end = offset + 36 + vertices * 12 + triangles * 16;
  need(vertices && triangles && end <= bytes.length, `Invalid stored level.cform length for ${name}`);
  return [bytes.subarray(graphs[0], graphEnd), bytes.subarray(offset, end)];
}

async function processGeometry(bytes, level, inspect) {
  const [graph, mesh] = geometryFiles(bytes, level);
  // Reuse the production parser with byte views from a pinned archive. The
  // import hook is scoped to this specific fresh module and writes no game files.
  const module = new URL(`../src/geometry.mjs?catalogue=${level.name}`, import.meta.url);
  const fsModule = 'data:text/javascript,' + encodeURIComponent(
    'export const readFileSync = path => globalThis[Symbol.for("zonem.catalogue.geometry")](path);',
  );
  const callback = Symbol.for('zonem.catalogue.geometry');
  need(!globalThis[callback], 'A stock geometry audit is already running');
  globalThis[callback] = (path) => path === 'level.ai' ? graph : path === 'level.cform' ? mesh : undefined;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (specifier === 'node:fs' && context.parentURL === module.href) return { url: fsModule, shortCircuit: true };
    return next(specifier, context);
  } });
  try {
    const { loadGeometry } = await import(module.href);
    return inspect(loadGeometry('', level.name));
  } finally {
    hook.deregister();
    delete globalThis[callback];
  }
}

function checkPose(geometry, pose) {
  const inBounds = geometry.allows(pose, pose);
  const steps = inBounds ? [[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]].filter(([x, z]) =>
    geometry.allows(pose, { ...pose, x: pose.x + x, z: pose.z + z })).length : 0;
  // Stock starts can be authored above the navigation surface to let the actor settle.
  const nearest = inBounds ? geometry.nearestNode(pose, { maxVertical: 2.5 }) : null;
  const verticalOffset = nearest ? pose.y - nearest.y : null;
  return { inBounds, steps, nearestNodeId: nearest?.id ?? null, verticalOffset };
}

function reachable(start, routes, from, to) {
  const seen = new Set([start]);
  for (const level of seen) {
    for (const route of routes) if (route[from] === level) seen.add(route[to]);
  }
  return seen;
}

export function classifyLevels(levels, routes, start = origin) {
  const usable = routes.filter((route) => route.usable);
  const physical = usable.filter((route) => !underground.test(route.from) && !underground.test(route.to) &&
    !auxiliary.has(route.from) && !auxiliary.has(route.to));
  const outward = reachable(start, physical, 'from', 'to');
  const inward = reachable(start, physical, 'to', 'from');
  const allOutward = reachable(start, usable, 'from', 'to');
  const allInward = reachable(start, usable, 'to', 'from');
  const hasRoundTrip = [...outward].some((level) => level !== start && inward.has(level));
  return Object.fromEntries(levels.map((level) => {
    const inRoutes = routes.filter((route) => route.to === level);
    const outRoutes = routes.filter((route) => route.from === level);
    const kind = auxiliary.has(level) ? 'auxiliary' : underground.test(level) ? 'underground' : 'surface';
    const reachableFromOrigin = outward.has(level);
    const canReturnToOrigin = inward.has(level);
    const twoWay = kind === 'surface' && hasRoundTrip && reachableFromOrigin && canReturnToOrigin;
    return [level, { kind, reachableFromOrigin, canReturnToOrigin, twoWay,
      reachableIncludingUnderground: allOutward.has(level), returnIncludingUnderground: allInward.has(level),
      in: inRoutes.filter((route) => route.usable).map(({ id }) => id),
      out: outRoutes.filter((route) => route.usable).map(({ id }) => id),
      blockedIn: inRoutes.filter((route) => !route.usable).map(({ id }) => id),
      blockedOut: outRoutes.filter((route) => !route.usable).map(({ id }) => id) }];
  }));
}

export function chooseStarts(levels, routes, starts) {
  return Object.fromEntries(Object.entries(levels).filter(([, level]) => level.twoWay).map(([name]) => {
    const inbound = routes.filter((route) => route.usable && route.to === name && levels[route.from]?.twoWay);
    const withNode = inbound.filter((route) => Number.isInteger(route.geometry?.arrival?.nearestNodeId));
    const fallback = withNode.find((route) => route.gate?.declaredDefaultGroups.includes('general')) ??
      withNode[0] ?? inbound[0];
    need(fallback, `No verified surface arrival for ${name}`);
    const candidates = starts.filter((start) => start.pose.level === name && start.geometry?.steps &&
      Number.isInteger(start.geometry.nearestNodeId));
    const stock = candidates.find(({ label }) => preferred.has(label)) ?? candidates[0];
    return [name, {
      nativeStart: stock
        ? { label: stock.label, source: 'stock-location-section', ...stock.pose }
        : { label: `zonem_start_${name}`, source: 'overlay-from-stock-arrival', route: fallback.id, ...fallback.arrival, yaw: 0 },
      travelFallback: { route: fallback.id, ...fallback.arrival },
    }];
  }));
}

export async function auditCatalogue({ portalDir, anomaly, startsPath, gatesPath }) {
  const spawnPath = join(portalDir, 'spawns', 'all.spawn');
  const sectionsPath = join(portalDir, 'configs', 'sr_teleport_sections.ltx');
  const spawn = pinned(spawnPath, '9c28aba407bdf31fb731f702623560ac8071276539ef99911d8b45df74de107b', 128 * 1024 ** 2);
  const settings = sections(pinned(sectionsPath, '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010',
    128 * 1024).toString('latin1'));
  const graph = readGraph(spawn);
  const catalogue = loadPortals({ spawnPath, sectionsPath, levels: [...graph.levels.keys()] });
  const gates = readGates(pinned(gatesPath, gatesSha, 512 * 1024).toString('latin1'));
  const { starts, rejected } = readStarts(pinned(startsPath, startsSha, 128 * 1024).toString('latin1'), graph);
  const pins = new Map([...readFileSync(new URL('../launcher/content.mjs', import.meta.url), 'utf8')
    .matchAll(/^db\/levels\/level_(\w+)\.db0 (\d+) ([a-f0-9]{64})$/gm)]
    .map(([, level, size, hash]) => [level, { size: Number(size), hash }]));
  const routes = catalogue.routes.map((route) => {
    const resolved = catalogue.destination(route.trigger, route.to);
    return { ...route,
      exactVertexPairs: Object.fromEntries(['trigger', 'handoff', 'nativeTrigger', 'arrival'].map((key) => {
        const { level, levelVertexId, gameVertexId } = route[key];
        return [key, graph.positionLevel(levelVertexId, gameVertexId) === level];
      })),
      portalAccepted: !!resolved && catalogue.enteringChanger(route.trigger, route.handoff) &&
        ['x', 'y', 'z', 'levelVertexId', 'gameVertexId'].every((key) => resolved[key] === route.arrival[key]),
      gate: { enable: settings.get(route.id).get('enable'), discoveryTable: gates.has(route.id),
        declaredDefaultGroups: gates.get(route.id) ?? [] },
      geometry: {},
    };
  });
  const geometry = {};
  for (const [name, level] of graph.levels) {
    const pin = name === 'fake_start' ? startupArchive : pins.get(name);
    const archive = join(anomaly, 'db', 'levels', name === 'fake_start' ? 'levels.db0' : `level_${name}.db0`);
    if (!pin || !existsSync(archive)) {
      geometry[name] = { status: 'missing', reason: pin ? 'archive-missing' : 'no-pinned-standalone-archive' };
      continue;
    }
    const bytes = pinned(archive, pin.hash, 512 * 1024 ** 2, pin.size);
    try {
      geometry[name] = await processGeometry(bytes, level, (loaded) => {
        for (const route of routes) {
          if (route.from === name) {
            route.geometry.trigger = checkPose(loaded, route.trigger);
            route.geometry.handoff = checkPose(loaded, route.handoff);
            route.geometry.nativeTrigger = checkPose(loaded, route.nativeTrigger);
          }
          if (route.to === name) route.geometry.arrival = checkPose(loaded, route.arrival);
        }
        for (const start of starts.filter(({ pose }) => pose.level === name)) start.geometry = checkPose(loaded, start.pose);
        return { status: 'passed', nodes: loaded.stats.nodes, triangles: loaded.stats.triangleCount };
      });
    } catch (error) {
      geometry[name] = { status: 'failed', reason: error.message };
    }
  }
  for (const route of routes) {
    route.usable = route.portalAccepted && route.geometry.trigger?.inBounds === true &&
      route.geometry.handoff?.inBounds === true && !!route.geometry.arrival?.steps;
  }
  const omittedSections = [...settings].filter(([id]) => !routes.some((route) => route.id === id))
    .map(([id, config]) => ({ id, enable: config.get('enable') ?? null,
      reason: config.has('position') ? 'inline-position' : config.get('enable') !== 'true'
        ? 'conditional-or-disabled' : 'no-verified-scripted-native-pair' }));
  const levels = classifyLevels([...graph.levels.keys()], routes);
  const levelData = chooseStarts(levels, routes, starts);
  return { version: 1, origin, levels, routes, geometry, starts, rejectedStarts: rejected, omittedSections, levelData };
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values } = parseArgs({ options: {
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
      anomaly: { type: 'string', default: join(local, 'Anomaly') },
      starts: { type: 'string', default: join(local, 'unpacker/config/configs/plugins/new_game_start_locations.ltx') },
      gates: { type: 'string', default: join(local, 'unpacker/scripts/scripts/txr_routes.script') },
      'write-levels': { type: 'boolean' },
    } });
    const review = await auditCatalogue({ portalDir: values['portal-dir'], anomaly: values.anomaly,
      startsPath: values.starts, gatesPath: values.gates });
    if (values['write-levels']) {
      const missing = Object.entries(review.geometry).filter(([, entry]) => entry.status !== 'passed')
        .map(([name, entry]) => `${name} (${entry.reason})`);
      need(!missing.length, `Full archive verification required before writing levels10.json. Review geometry for ${missing.join(', ')}.`);
      writeFileSync(join(local, 'levels10.json'), JSON.stringify(review.levelData, null, 2) + '\n', { flag: 'wx' });
    }
    console.log(JSON.stringify(review, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
