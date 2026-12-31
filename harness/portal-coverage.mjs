import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadGeometry } from '../src/geometry.mjs';
import { loadPortalInventory } from '../src/portal-inventory.mjs';
import { inspectEndpoint } from './geometry-catalogue.mjs';

const origin = 'l01_escape';
const fields = ['level', 'x', 'y', 'z', 'levelVertexId', 'gameVertexId', 'yaw'];
const surface = (level) => !/^(?:fake_start$|l\d+u_|jupiter_underground$|labx8$)/.test(level);

function reach(routes, from, to) {
  const seen = new Set([origin]);
  for (const level of seen) {
    for (const route of routes) if (route[from] === level) seen.add(route[to]);
  }
  return [...seen].sort();
}

function coverage(routes) {
  const fromCordon = reach(routes, 'from', 'to');
  const toCordon = reach(routes, 'to', 'from');
  const reverse = new Set(toCordon);
  return { fromCordon, toCordon, roundTrip: fromCordon.filter((level) => reverse.has(level)) };
}

function connectionCoverage(scripted, native) {
  const connections = new Map();
  function direction(from, to) {
    const key = `${from}/${to}`;
    if (!connections.has(key)) connections.set(key, { from, to, scripted: [], native: [] });
    return connections.get(key);
  }
  for (const entry of scripted) direction(entry.from, entry.to).scripted.push(entry.id);
  for (const entry of native) {
    if (entry.status === 'cross-map') direction(entry.source.level, entry.target).native.push(entry.objectId);
  }
  const pairs = [...connections.values()];
  const scriptedGraph = pairs.filter((edge) => edge.scripted.length);
  const nativeGraph = pairs.filter((edge) => edge.native.length);
  const surfaceEdges = (routes) => routes.filter(({ from, to }) => surface(from) && surface(to));
  return { pairs, scripted: coverage(scriptedGraph), native: coverage(nativeGraph),
    scriptedSurface: coverage(surfaceEdges(scriptedGraph)), nativeSurface: coverage(surfaceEdges(nativeGraph)) };
}

export function comparePortalCoverage(scripted, native) {
  const checked = (record) => record.geometryStatus === 'passed';
  const authored = connectionCoverage(scripted, native);
  const geometry = connectionCoverage(scripted.filter((route) => checked(route) && route.lookup === 'passed'), native.filter(checked));
  return { ...authored, geometry };
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { highWaterMark: 1024 ** 2 })) hash.update(bytes);
  return hash.digest('hex');
}

export async function verifyGeometry(folder, level, graph, evidence) {
  const ai = join(folder, 'level.ai');
  const header = Buffer.alloc(56);
  const handle = openSync(ai, 'r');
  try {
    if (readSync(handle, header) !== header.length || header.readUInt32LE(0) !== 10 ||
        header.subarray(40).toString('hex') !== graph.graphGuid || header.readUInt32LE(4) !== graph.nodes) {
      throw Error(`Level graph identity does not match all.spawn for ${level}`);
    }
  } finally {
    closeSync(handle);
  }
  for (const file of ['level.ai', 'level.cform']) {
    const digest = evidence.files?.[file]?.sha256;
    if (!/^[a-f0-9]{64}$/.test(digest ?? '') || await hashFile(join(folder, file)) !== digest) {
      throw Error(`${file} differs from the geometry batch for ${level}`);
    }
  }
  return loadGeometry(folder, level);
}

function scriptedStatus(catalogue, route) {
  const actual = catalogue.destination(route.trigger, route.to);
  const remote = { ...route.trigger, x: route.trigger.x + 10000 };
  return actual && fields.every((field) => actual[field] === route.arrival[field]) &&
    catalogue.enteringChanger(route.trigger, route.handoff) &&
    !catalogue.destination(remote, route.to) && !catalogue.enteringChanger(remote, route.handoff) ? 'passed' : 'failed';
}

function checkLevel(geometry, level, native, scripted) {
  for (const entry of native) {
    if (entry.source.level === level) entry.geometry.source = inspectEndpoint(geometry, entry.source, entry.target);
    if (entry.arrival.level === level) entry.geometry.arrival = inspectEndpoint(geometry, entry.arrival, entry.source.level);
  }
  for (const route of scripted) {
    if (route.from === level) {
      route.geometry.trigger = inspectEndpoint(geometry, route.trigger, route.to);
      route.geometry.handoff = inspectEndpoint(geometry, route.handoff, route.to);
      route.geometry.nativeTrigger = inspectEndpoint(geometry, route.nativeTrigger, route.to);
    }
    if (route.to === level) route.geometry.arrival = inspectEndpoint(geometry, route.arrival, route.from);
  }
}

export function endpointStatus(geometry, sourceKeys) {
  const endpoints = [...sourceKeys, 'arrival'].map((key) => geometry[key]);
  if (endpoints.some((point) => point && (!point.inBounds || !point.rejectsOtherLevel))) return 'failed';
  if (geometry.arrival && !geometry.arrival.acceptedSteps.length) return 'failed';
  return endpoints.every(Boolean) ? 'passed' : 'unavailable';
}

export async function auditPortalCoverage({ portalDir, geometryRoot }) {
  const { levels, catalogue, native, omittedSections } = loadPortalInventory({
    spawnPath: join(portalDir, 'spawns', 'all.spawn'), sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx'),
  });
  const scripted = catalogue.routes.map((route) => ({ ...route, lookup: scriptedStatus(catalogue, route), geometry: {} }));
  const candidates = native.map((record) => ({ ...record, geometry: {} }));
  const batch = geometryRoot ? JSON.parse(readFileSync(join(geometryRoot, 'report.json'), 'utf8')) : null;
  if (batch && (batch.version !== 1 || !batch.geometry || typeof batch.geometry !== 'object')) {
    throw Error('Expected a geometry-catalogue batch report');
  }
  const geometry = {};
  for (const [level, graph] of Object.entries(levels)) {
    const evidence = batch?.geometry[level];
    if (!evidence) {
      geometry[level] = { status: 'unavailable' };
      continue;
    }
    if (evidence.status !== 'passed') {
      geometry[level] = { status: 'failed', reason: 'Map geometry batch did not pass' };
      continue;
    }
    try {
      const loaded = await verifyGeometry(join(geometryRoot, 'levels', level), level, graph, evidence);
      checkLevel(loaded, level, candidates, scripted);
      geometry[level] = { status: 'passed' };
    } catch (error) {
      geometry[level] = { status: 'failed', reason: error.message };
    }
  }
  for (const record of candidates) record.geometryStatus = record.status === 'cross-map' ?
    endpointStatus(record.geometry, ['source']) : 'ineligible';
  for (const route of scripted) route.geometryStatus = endpointStatus(route.geometry, ['trigger', 'handoff', 'nativeTrigger']);
  const coverage = comparePortalCoverage(scripted, candidates);
  const ok = scripted.every((route) => route.lookup === 'passed' && route.geometryStatus !== 'failed') &&
    Object.values(geometry).every(({ status }) => status !== 'failed');
  return { version: 1, ok, levels, coverage, geometry, scripted, native: candidates, omittedSections };
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values } = parseArgs({ options: {
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
      'geometry-root': { type: 'string', default: join(local, 'geometry13', 'stock-surface') },
      'inventory-only': { type: 'boolean' }, output: { type: 'string' },
    } });
    const report = await auditPortalCoverage({ portalDir: values['portal-dir'],
      geometryRoot: values['inventory-only'] ? undefined : values['geometry-root'] });
    const json = JSON.stringify(report, null, 2) + '\n';
    if (values.output) writeFileSync(values.output, json, { flag: 'wx' });
    else process.stdout.write(json);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
