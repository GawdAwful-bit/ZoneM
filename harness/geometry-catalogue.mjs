import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadGeometry } from '../src/geometry.mjs';
import { surfaceLevels } from '../src/maps.mjs';
import { loadPortals } from '../src/portals.mjs';
import { classifyLevels } from './catalogue.mjs';

const stockLevels = [...surfaceLevels, 'jupiter', 'zaton', 'pripyat'];
const geometryFiles = ['level.ai', 'level.cform'];
const arrivalFields = ['level', 'x', 'y', 'z', 'levelVertexId', 'gameVertexId'];
const steps = [['east', 0.25, 0], ['west', -0.25, 0], ['north', 0, 0.25], ['south', 0, -0.25]];
const manifest = new URL('../launcher/content.mjs', import.meta.url);

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { highWaterMark: 1024 ** 2 })) hash.update(bytes);
  return hash.digest('hex');
}

function archivePins() {
  const source = readFileSync(manifest, 'utf8');
  return new Map([...source.matchAll(/^(db\/levels\/level_(\w+)\.db0) (\d+) ([a-f0-9]{64})$/gm)]
    .map(([, file, level, size, sha256]) => [level, { file, size: Number(size), sha256 }]));
}

function extract(converter, archive, staging) {
  mkdirSync(staging);
  for (const file of geometryFiles) {
    const job = spawnSync(converter, ['-unpack', '-xdb', archive, '-flt', file, '-dir', staging], {
      cwd: staging, windowsHide: true, encoding: 'utf8', timeout: 120_000,
    });
    const log = [job.stdout, job.stderr, job.error?.message].filter(Boolean).join('\n');
    writeFileSync(join(staging, `${file}.log`), log);
    if (job.error || job.status !== 0) throw Error(`Converter failed for ${file}. See ${staging}`);
  }
}

export function inspectEndpoint(geometry, pose, otherLevel) {
  const inBounds = geometry.allows(pose, pose);
  const acceptedSteps = steps.filter(([, dx, dz]) => inBounds &&
    geometry.allows(pose, { ...pose, x: pose.x + dx, z: pose.z + dz })).map(([direction]) => direction);
  const nearest = inBounds ? geometry.nearestNode(pose, { maxVertical: 2.5 }) : null;
  const foreign = { ...pose, level: otherLevel };
  const rejectsOtherLevel = !geometry.allows(foreign, pose) && !geometry.allows(pose, foreign) &&
    !geometry.clearShot(foreign, pose) && !geometry.clearShot(pose, foreign);
  return { inBounds, acceptedSteps, rejectsOtherLevel, nearestNodeId: nearest?.id ?? null,
    verticalOffset: nearest ? pose.y - nearest.y : null };
}

// The production loader has already validated the CFORM v4 layout. Find a short
// segment through the interior of a mesh face, with both endpoints in bounds.
export function findWallWitness(mesh, geometry, level) {
  const firstTriangle = 36 + mesh.readUInt32LE(4) * 12;
  const vertex = (offset) => {
    const start = 36 + mesh.readUInt32LE(offset) * 12;
    return [0, 4, 8].map((delta) => mesh.readFloatLE(start + delta));
  };
  for (let offset = firstTriangle; offset < mesh.length; offset += 16) {
    const a = vertex(offset), b = vertex(offset + 4), c = vertex(offset + 8);
    const u = b.map((value, axis) => value - a[axis]);
    const v = c.map((value, axis) => value - a[axis]);
    const nx = u[1] * v[2] - u[2] * v[1];
    const ny = u[2] * v[0] - u[0] * v[2];
    const nz = u[0] * v[1] - u[1] * v[0];
    const horizontal = Math.hypot(nx, nz);
    if (horizontal < 1e-5 || Math.abs(ny) > horizontal / 2) continue;
    const [x, y, z] = a.map((value, axis) => (value + b[axis] + c[axis]) / 3);
    const dx = 0.25 * nx / horizontal, dz = 0.25 * nz / horizontal;
    const from = { level, x: x - dx, y: y - 0.85, z: z - dz };
    const to = { level, x: x + dx, y: y - 0.85, z: z + dz };
    const sightFrom = { ...from, y };
    const sightTo = { ...to, y };
    if ([from, to].every((pose) => geometry.allows(pose, pose)) &&
        [sightFrom, sightTo].every((pose) => geometry.clearShot(pose, pose)) &&
        !geometry.allows(from, to) && !geometry.allows(to, from) &&
        !geometry.clearShot(sightFrom, sightTo) && !geometry.clearShot(sightTo, sightFrom)) {
      return { triangle: (offset - firstTriangle) / 16, from, to, sightHeight: y };
    }
  }
  return null;
}

function checkPortal(catalogue, route) {
  const arrival = catalogue.destination(route.trigger, route.to);
  const distant = { ...route.trigger, x: route.trigger.x + 10000 };
  return {
    resolvesArrival: !!arrival && arrivalFields.every((key) => arrival[key] === route.arrival[key]),
    acceptsHandoff: catalogue.enteringChanger(route.trigger, route.handoff),
    rejectsDistantTrigger: !catalogue.destination(distant, route.to) && !catalogue.enteringChanger(distant, route.handoff),
  };
}

async function prepareLevel({ level, pin, anomaly, converter, output, routes }) {
  const archive = join(anomaly, pin.file);
  const archiveStat = statSync(archive);
  if (!archiveStat.isFile() || archiveStat.size !== pin.size || await hashFile(archive) !== pin.sha256) {
    throw Error(`Archive does not match the pinned stock content: ${archive}`);
  }
  const staging = join(output, 'work', level);
  extract(converter, archive, staging);
  const folder = join(staging, 'levels', level);
  const geometry = loadGeometry(folder, level);
  const mesh = readFileSync(join(folder, 'level.cform'));
  const wall = findWallWitness(mesh, geometry, level);
  if (!wall) throw Error('No bidirectional movement and sight collision witness found');

  for (const route of routes) {
    if (route.from === level) {
      for (const key of ['trigger', 'handoff', 'nativeTrigger']) {
        route.geometry[key] = inspectEndpoint(geometry, route[key], route.to);
      }
    }
    if (route.to === level) route.geometry.arrival = inspectEndpoint(geometry, route.arrival, route.from);
  }

  const files = {
    'level.ai': { sha256: await hashFile(join(folder, 'level.ai')) },
    'level.cform': { sha256: createHash('sha256').update(mesh).digest('hex') },
  };
  const geometryDir = join(output, 'levels', level);
  renameSync(folder, geometryDir);
  return { status: 'passed', archive: pin, geometryDir, files, stats: geometry.stats, wall };
}

export function routePasses(route) {
  const { resolvesArrival, acceptsHandoff, rejectsDistantTrigger } = route.portal;
  return resolvesArrival && acceptsHandoff && rejectsDistantTrigger &&
    ['trigger', 'handoff', 'nativeTrigger', 'arrival'].every((key) =>
      route.geometry[key]?.inBounds && route.geometry[key]?.rejectsOtherLevel) &&
    route.geometry.arrival.acceptedSteps.length > 0;
}

export async function prepareGeometryCatalogue({ anomaly, converter, portalDir, output, levels }) {
  const selected = levels.length ? levels : stockLevels;
  const wanted = new Set(selected);
  if (wanted.size !== selected.length || selected.some((level) => !stockLevels.includes(level))) {
    throw Error('Provide distinct stock surface level IDs');
  }
  output = resolve(output);
  const catalogue = loadPortals({ spawnPath: join(portalDir, 'spawns', 'all.spawn'),
    sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx'), levels: stockLevels });
  const routes = catalogue.routes.filter(({ from, to }) => wanted.has(from) && wanted.has(to))
    .map((route) => ({ ...route, portal: checkPortal(catalogue, route), geometry: {} }));
  const excludedRoutes = catalogue.routes.filter(({ from, to }) => wanted.has(from) !== wanted.has(to))
    .map(({ id, from, to }) => ({ id, from, to }));
  const pins = archivePins();
  const geometry = {};
  mkdirSync(output);
  mkdirSync(join(output, 'levels'));
  mkdirSync(join(output, 'work'));
  for (const level of selected) {
    const pin = pins.get(level);
    try {
      if (!pin) throw Error('No pinned standalone archive');
      geometry[level] = await prepareLevel({ level, pin, anomaly: resolve(anomaly), converter: resolve(converter), output, routes });
    } catch (error) {
      geometry[level] = { status: 'failed', reason: error.message };
    }
  }
  for (const route of routes) {
    route.usable = geometry[route.from].status === 'passed' && geometry[route.to].status === 'passed' && routePasses(route);
  }
  const ok = Object.values(geometry).every(({ status }) => status === 'passed') && routes.every(({ usable }) => usable);
  const report = { version: 1, ok, geometry, routes, excludedRoutes, coverage: classifyLevels(selected, routes) };
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

if (import.meta.main) {
  try {
    const local = fileURLToPath(new URL('../.local/', import.meta.url));
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      anomaly: { type: 'string', default: join(local, 'Anomaly') }, converter: { type: 'string' },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') }, output: { type: 'string' },
    } });
    if (!values.output) throw Error('Usage: node harness/geometry-catalogue.mjs --output NEW_DIR [LEVEL ...]');
    const report = await prepareGeometryCatalogue({ anomaly: values.anomaly,
      converter: values.converter ?? join(values.anomaly, 'tools', 'converter.exe'), portalDir: values['portal-dir'],
      output: values.output, levels: positionals });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
