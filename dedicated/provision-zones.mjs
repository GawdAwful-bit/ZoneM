import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './server.mjs';
import { provisionWorker } from './worker.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { surfaceLevels, surfaceMaps } from '../src/maps.mjs';
import { loadPortals } from '../src/portals.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const workerSettings = {
  [cordon]: 'simulationGame', [garbage]: 'garbageGame',
  l03_agroprom: 'agropromGame', k01_darkscape: 'darkscapeGame',
};
const geometrySettings = {
  [cordon]: 'geometryDir', [garbage]: 'garbageGeometryDir',
  l03_agroprom: 'agropromGeometryDir', k01_darkscape: 'darkscapeGeometryDir',
};
const portalFiles = ['spawns/all.spawn', 'configs/sr_teleport_sections.ltx'];
const geometryFiles = ['level.ai', 'level.cform'];
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function realDirectory(path) {
  const canonical = realpathSync(resolve(path));
  if (!entry(canonical)?.isDirectory()) throw Error(`Expected a directory at ${canonical}`);
  return canonical;
}

function requireFile(path) {
  if (!entry(path)?.isFile()) throw Error(`Expected a regular file at ${path}`);
}

function canonical(path) {
  if (entry(path)) return realpathSync(path);
  const parent = dirname(path);
  if (parent === path) throw Error(`Cannot find an existing parent for ${path}`);
  return join(canonical(parent), basename(path));
}

function inside(root, path) {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function routeCheck(portals, levels, loadRouteCatalogue) {
  const [spawnPath, sectionsPath] = portalFiles.map((file) => join(portals, file));
  requireFile(spawnPath);
  requireFile(sectionsPath);
  return loadRouteCatalogue({ spawnPath, sectionsPath, levels }).routes;
}

function verifyRoundTrips(routes, levels) {
  for (const reverse of [false, true]) {
    const seen = new Set([cordon]);
    for (const level of seen) {
      for (const route of routes) {
        const [from, to] = reverse ? [route.to, route.from] : [route.from, route.to];
        if (from === level && levels.includes(to)) seen.add(to);
      }
    }
    const missing = levels.filter((level) => !seen.has(level));
    if (missing.length)
      throw Error(`No verified round trip through the configured maps for ${missing.join(', ')}. Include the connecting maps.`);
  }
}

function geometryAt(path, level, verifyGeometry) {
  if (!path || !entry(path)) return;
  const directory = realDirectory(path);
  for (const file of geometryFiles) requireFile(join(directory, file));
  verifyGeometry(directory, level);
  return directory;
}

function updateConfig(original, settings) {
  const text = original.toString('utf8');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const remaining = new Map(Object.entries(settings));
  for (const value of remaining.values()) {
    if (value !== value.trim() || /[\r\n\0]/.test(value)) throw Error('A path cannot be represented in server.cfg.');
  }
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/).map((line) => {
    const key = /^\s*([A-Za-z]+)\s*=/.exec(line)?.[1];
    if (!remaining.has(key)) return line;
    const value = remaining.get(key);
    remaining.delete(key);
    return (line.startsWith('\uFEFF') ? '\uFEFF' : '') + `${key}=${value}`;
  });
  for (const [key, value] of remaining) lines.push(`${key}=${value}`);
  return lines.join(newline) + newline;
}

function plan(options, { loadRouteCatalogue, verifyGeometry }) {
  const { levels: requested, geometryDir } = options;
  const directory = realDirectory(options.directory);
  const game = realDirectory(options.game);
  const portal = realDirectory(options.portalDir);
  const geometryRoot = geometryDir && realDirectory(geometryDir);
  const configPath = join(directory, 'server.cfg');
  requireFile(configPath);
  const original = readFileSync(configPath);
  const config = loadConfig(directory);
  // Combat is already an explicit server option. Each managed map receives
  // its own connector, target namespace and stock level cross table.
  const selected = typeof requested === 'string' ? requested.split(',').map((level) => level.trim()) : [];
  if (!selected.length || selected.some((level) => !surfaceLevels.includes(level)) ||
    new Set(selected).size !== selected.length)
    throw Error('--levels must list distinct supported engine level IDs.');
  const current = {
    ...Object.fromEntries(Object.entries(workerSettings).map(([level, key]) => [level, config[key]])),
    ...config.additionalWorkers,
  };
  const levels = [...new Set([cordon, garbage, ...Object.keys(current).filter((level) => current[level]), ...selected])];
  // Cordon stays resident while a crossing reserves both its source and destination.
  const minimumSlots = levels.length > 2 ? 3 : 2;
  const maxZoneWorkers = options.maxZoneWorkers ?? Math.max(minimumSlots, config.maxZoneWorkers);
  if (!/^\d+$/.test(String(maxZoneWorkers)) || Number(maxZoneWorkers) < minimumSlots ||
    Number(maxZoneWorkers) > surfaceLevels.length)
    throw Error(`--max-zone-workers must be between ${minimumSlots} and ${surfaceLevels.length} for the configured maps.`);

  const root = canonical(resolve(directory, config.workerRoot || 'workers'));
  if (!inside(directory, root) || root === directory)
    throw Error('workerRoot must be a dedicated folder inside the private server directory.');
  if (entry(root) && !entry(root).isDirectory()) throw Error(`Expected a worker root directory at ${root}`);
  const workers = levels.map((level) => {
    const existing = Boolean(current[level]);
    const path = existing ? realDirectory(current[level]) : join(root, level);
    if (inside(path, directory) || inside(path, game) || inside(game, path))
      throw Error(`The worker for ${level} overlaps the server folder or source game: ${path}`);
    if (existing) {
      requireFile(join(path, '.zonem-host'));
      if (entry(join(path, '.zonem-host.lock'))) throw Error(`Stop the worker for ${level} before setup.`);
    } else if (entry(path)) {
      throw Error(`Worker destination already exists: ${path}. Configure that worker explicitly or choose another workerRoot.`);
    }
    return { level, path, existing };
  });
  for (const [index, worker] of workers.entries()) {
    if (workers.slice(0, index).some(({ path }) => inside(path, worker.path) || inside(worker.path, path)))
      throw Error('Each map needs a separate worker directory.');
  }
  if (workers.some(({ existing }) => !existing)) {
    requireFile(join(game, 'bin', 'AnomalyDX11.exe'));
    requireFile(join(game, 'fsgame.ltx'));
    if (!entry(join(game, 'db'))?.isDirectory()) throw Error('Expected an unpacked launcher Game directory.');
    if (entry(join(game, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')))
      throw Error('Close the source game session and restore its settings before provisioning.');
    if (workers.some(({ existing, level }) => !existing && surfaceMaps[level].overlay) &&
      entry(join(game, 'gamedata', 'configs', 'plugins', 'new_game_start_locations.ltx')))
      throw Error('This source Game already has a loose start-location plugin. Use a stock copy for overlay maps.');
  }

  verifyRoundTrips(routeCheck(portal, levels, loadRouteCatalogue), levels);
  const geometry = new Map();
  let useExplicitGeometry = false;
  for (const level of levels) {
    const explicit = geometryRoot && (geometryAt(join(geometryRoot, level), level, verifyGeometry) ||
      geometryAt(join(geometryRoot, 'levels', level), level, verifyGeometry));
    useExplicitGeometry ||= Boolean(explicit);
    const key = geometrySettings[level];
    const existing = key ? config[key] : config.portalDir && join(config.portalDir, 'levels', level);
    if (!explicit && key && existing && !entry(existing))
      throw Error(`Configured ${key} directory does not exist: ${existing}`);
    const fromStock = join(portal, 'levels', level);
    const source = explicit || geometryAt(existing, level, verifyGeometry) || geometryAt(fromStock, level, verifyGeometry);
    if (source) geometry.set(level, source);
  }
  if (geometryRoot && !useExplicitGeometry)
    throw Error('--geometry-dir does not contain any configured level folders.');
  const needsPortalCopy = [...geometry].some(([level, path]) =>
    !geometrySettings[level] && relative(canonical(join(portal, 'levels', level)), path) !== '');
  const portalDir = needsPortalCopy ? join(directory, `zone-data-${randomUUID()}`) : portal;
  const settings = {
    portalDir,
    workerRoot: relative(directory, root),
    additionalMaps: levels.filter((level) => !Object.hasOwn(workerSettings, level)).join(','),
    maxZoneWorkers: String(maxZoneWorkers),
    persistSimulation: 'true',
  };
  for (const { level, path, existing } of workers) {
    if (!existing && workerSettings[level]) settings[workerSettings[level]] = relative(directory, path);
    if (geometrySettings[level] && geometry.has(level) && geometry.get(level) !== config[geometrySettings[level]])
      settings[geometrySettings[level]] = geometry.get(level);
  }
  return { original, configPath, config, game, portal, root, directory, levels, workers, geometry,
    needsPortalCopy, portalDir, settings, updated: updateConfig(original, settings) };
}

function copyInto(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
}

function writePrivate(path, data) {
  writeFileSync(path, data, { flag: 'wx', mode: 0o600, flush: true });
}

function lock(path) {
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error) {
    if (error.code === 'EEXIST') throw Error(`Another setup or worker is active: ${path}`);
    throw error;
  }
  return path;
}

async function reserve(config) {
  const guard = createServer((socket) => socket.destroy());
  try {
    guard.listen({ host: config.host, port: config.port, exclusive: true });
    await once(guard, 'listening');
    return guard;
  } catch (error) {
    throw Error(`Stop the dedicated server and free port ${config.port} before provisioning zones.`, { cause: error });
  }
}

export async function provisionZones(options, services = {}) {
  const loadRouteCatalogue = services.loadPortals ?? loadPortals;
  const verifyGeometry = services.loadGeometry ?? loadGeometry;
  const copyWorker = services.provisionWorker ?? provisionWorker;
  const setup = plan(options, { loadRouteCatalogue, verifyGeometry });
  const summary = {
    directory: setup.directory, workers: setup.workers, portalDir: setup.portalDir,
    geometry: Object.fromEntries(setup.geometry), maxZoneWorkers: Number(setup.settings.maxZoneWorkers),
    persistSimulation: true,
  };
  if (options.dryRun) return { ...summary, dryRun: true };

  const guard = await reserve(setup.config);
  const locks = [], created = [], missingRoots = [];
  let staging;
  try {
    locks.push(lock(join(setup.directory, '.playtest-setup.lock')));
    for (const { path, existing } of setup.workers)
      if (existing) locks.push(lock(join(path, '.zonem-host.lock')));
    if (!readFileSync(setup.configPath).equals(setup.original))
      throw Error('server.cfg changed during preflight. Run setup again.');

    staging = mkdtempSync(join(setup.directory, '.zonem-zone-setup-'));
    writePrivate(join(staging, 'server.cfg'), setup.updated);
    loadConfig(staging);
    if (setup.needsPortalCopy) {
      mkdirSync(setup.portalDir, { mode: 0o700 });
      created.push(setup.portalDir);
      for (const file of portalFiles) copyInto(join(setup.portal, file), join(setup.portalDir, file));
      for (const [level, source] of setup.geometry) {
        if (geometrySettings[level]) continue;
        const target = join(setup.portalDir, 'levels', level);
        for (const file of geometryFiles) copyInto(join(source, file), join(target, file));
        verifyGeometry(target, level);
      }
    }
    verifyRoundTrips(routeCheck(setup.portalDir, setup.levels, loadRouteCatalogue), setup.levels);
    if (relative(setup.root, canonical(setup.root))) throw Error('workerRoot changed during setup.');
    if (setup.workers.some(({ existing }) => !existing) && !entry(setup.root)) {
      for (let path = setup.root; !entry(path); path = dirname(path)) missingRoots.push(path);
      mkdirSync(setup.root, { recursive: true, mode: 0o700 });
    }
    for (const { path, existing } of setup.workers) {
      if (existing) continue;
      copyWorker(setup.game, path);
      created.push(path);
    }
    if (!readFileSync(setup.configPath).equals(setup.original))
      throw Error('server.cfg changed during provisioning. Run setup again.');
    const backup = join(setup.directory, `server.cfg.before-zones-${randomUUID()}`);
    writePrivate(backup, setup.original);
    renameSync(join(staging, 'server.cfg'), setup.configPath);
    return { ...summary, backup, dryRun: false };
  } catch (error) {
    const failures = [];
    for (const path of created.reverse()) {
      try { rmSync(path, { recursive: true, force: true }); } catch (cleanupError) { failures.push(cleanupError); }
    }
    for (const path of missingRoots) {
      if (entry(path)) {
        try { rmdirSync(path); } catch (cleanupError) {
          if (cleanupError.code !== 'ENOTEMPTY' && cleanupError.code !== 'EEXIST') failures.push(cleanupError);
          break;
        }
      }
    }
    if (failures.length) throw new AggregateError([error, ...failures], `${error.message} Cleanup was incomplete.`);
    throw error;
  } finally {
    const failures = [];
    try {
      if (staging) {
        try { rmSync(staging, { recursive: true, force: true }); } catch (error) { failures.push(error); }
      }
      for (const path of locks.reverse()) {
        try { unlinkSync(path); } catch (error) { failures.push(error); }
      }
    } finally {
      await new Promise((done) => guard.close(done));
    }
    if (failures.length) throw new AggregateError(failures, 'Could not remove all setup staging files or locks.');
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      directory: { type: 'string' }, game: { type: 'string' }, 'portal-dir': { type: 'string' },
      levels: { type: 'string' }, 'geometry-dir': { type: 'string' }, 'max-zone-workers': { type: 'string' },
      'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) {
      console.log('Usage: node provision-zones.mjs --directory SERVER --game GAME --portal-dir STOCK --levels ID,ID [--geometry-dir DIR] [--max-zone-workers N] [--dry-run]');
    } else {
      if (!values.directory || !values.game || !values['portal-dir'] || !values.levels)
        throw Error('Provide --directory, --game, --portal-dir and --levels. Use --help for usage.');
      const result = await provisionZones({
        directory: values.directory, game: values.game, portalDir: values['portal-dir'],
        levels: values.levels, geometryDir: values['geometry-dir'], maxZoneWorkers: values['max-zone-workers'],
        dryRun: values['dry-run'],
      });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
