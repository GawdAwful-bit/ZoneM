import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadGeometry } from '../src/geometry.mjs';
import { loadPortalInventory } from '../src/portal-inventory.mjs';
import { findWallWitness } from './geometry-catalogue.mjs';

const manifest = new URL('../launcher/content.mjs', import.meta.url);
const graphFile = 'level.ai';
const collisionFile = 'level.cform';
const files = [graphFile, collisionFile];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function archivePins() {
  const source = readFileSync(manifest, 'utf8');
  return new Map([...source.matchAll(/^(db\/levels\/(levels|level_([a-z0-9_]+))\.db0) (\d+) ([a-f0-9]{64})$/gm)]
    .map(([, path, base, level, size, sha256]) => [level ?? 'fake_start', {
      path, file: `${base}.db0`, size: Number(size), sha256,
    }]));
}

export function selectPortalBatchLevels(levels, existing, requested) {
  const selected = requested.length ? requested : Object.keys(levels).filter((level) => existing[level]?.status !== 'passed');
  if (new Set(selected).size !== selected.length || selected.some((level) => !Object.hasOwn(levels, level))) {
    throw Error('Provide distinct engine level IDs from the pinned game graph');
  }
  return selected;
}

// The graph GUID identifies the level. Match its exact bytes to the archive,
// then attest that the converter also selected the stored CFORM beside it.
// Outskirts is the pinned exception with data between the two files.
export function verifyStoredPortalPair(archive, graph, mesh, level, expected) {
  if (graph.length !== 56 + expected.nodes * 23 || graph.readUInt32LE(0) !== 10 ||
      graph.readUInt32LE(4) !== expected.nodes || graph.subarray(40, 56).toString('hex') !== expected.graphGuid) {
    throw Error(`Extracted level.ai does not match all.spawn for ${level}`);
  }
  const guid = graph.subarray(40, 56);
  let graphOffset = -1;
  for (let at = archive.indexOf(guid); at !== -1; at = archive.indexOf(guid, at + guid.length)) {
    const start = at - 40;
    if (start < 0 || !archive.subarray(start, start + graph.length).equals(graph)) continue;
    if (graphOffset !== -1) throw Error(`Duplicate stored graph for ${level}`);
    graphOffset = start;
  }
  if (graphOffset === -1) throw Error(`Extracted graph differs from the pinned archive for ${level}`);
  const meshOffset = level === 'pripyat' ? 39230692 : graphOffset + graph.length;
  if (mesh.length < 36 || mesh.readUInt32LE(0) !== 4 ||
      !archive.subarray(meshOffset, meshOffset + mesh.length).equals(mesh)) {
    throw Error(`Extracted collision mesh differs from the pinned archive for ${level}`);
  }
  return { graphOffset, meshOffset };
}

function extract(converter, archive, work) {
  mkdirSync(work);
  for (const file of files) {
    const process = spawnSync(converter, ['-unpack', '-xdb', archive, '-flt', file, '-dir', work], {
      cwd: work, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 1024 ** 2,
    });
    writeFileSync(join(work, `${file}.log`), [process.stdout, process.stderr, process.error?.message].filter(Boolean).join('\n'));
    if (process.error || process.status !== 0) throw Error(`Converter failed for ${file}. See ${work}`);
  }
}

function prepareLevel({ archiveDir, converter, level, expected, pin, output }) {
  const archivePath = join(archiveDir, pin.file);
  const stat = lstatSync(archivePath);
  if (!stat.isFile() || stat.size !== pin.size) throw Error(`Unexpected stock archive size or type for ${level}`);
  const archive = readFileSync(archivePath);
  if (hash(archive) !== pin.sha256) throw Error(`Stock archive SHA-256 mismatch for ${level}`);

  const work = join(output, 'work', level);
  extract(converter, archivePath, work);
  const folder = join(work, 'levels', level);
  for (const file of files) {
    const entry = lstatSync(join(folder, file));
    if (!entry.isFile() || !entry.size || entry.size > archive.length) throw Error(`Invalid extracted ${file} for ${level}`);
  }
  const graph = readFileSync(join(folder, graphFile));
  const mesh = readFileSync(join(folder, collisionFile));
  const offsets = verifyStoredPortalPair(archive, graph, mesh, level, expected);
  const geometry = loadGeometry(folder, level);
  const wall = findWallWitness(mesh, geometry, level);
  const geometryDir = join(output, 'levels', level);
  renameSync(folder, geometryDir);
  return { status: 'passed', geometryDir, archive: { file: pin.path, size: pin.size, sha256: pin.sha256 }, offsets,
    files: { [graphFile]: { sha256: hash(graph) }, [collisionFile]: { sha256: hash(mesh) } }, stats: geometry.stats, wall };
}

export function runPortalBatch({ archiveDir, baseline, converter, output, portalDir, requested = [] }) {
  const { levels } = loadPortalInventory({
    spawnPath: join(portalDir, 'spawns', 'all.spawn'), sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx'),
  });
  const existing = requested.length ? {} : JSON.parse(readFileSync(baseline, 'utf8')).geometry;
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw Error('Expected a baseline geometry report');
  const selected = selectPortalBatchLevels(levels, existing, requested);
  const pins = archivePins();
  output = resolve(output);
  mkdirSync(output);
  mkdirSync(join(output, 'levels'));
  mkdirSync(join(output, 'work'));
  const geometry = {};
  for (const level of selected) {
    try {
      const pin = pins.get(level);
      if (!pin) throw Error('Missing archive pin');
      geometry[level] = prepareLevel({ archiveDir: resolve(archiveDir), converter: resolve(converter), level,
        expected: levels[level], pin, output });
    } catch (error) {
      geometry[level] = { status: 'failed', reason: error.message };
    }
  }
  const ok = Object.values(geometry).every(({ status }) => status === 'passed');
  const report = { version: 1, ok, geometry };
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

if (import.meta.main) {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      'archive-dir': { type: 'string', default: join(local, 'public-alpha', 'Game', 'db', 'levels') },
      baseline: { type: 'string', default: join(local, 'geometry13', 'stock-surface', 'report.json') },
      converter: { type: 'string', default: join(local, 'unpacker', 'converter.exe') },
      output: { type: 'string', default: join(local, 'portal-batch') },
      'portal-dir': { type: 'string', default: join(local, 'mapdata8') },
    } });
    const report = runPortalBatch({ archiveDir: values['archive-dir'], baseline: values.baseline, converter: values.converter,
      output: values.output, portalDir: values['portal-dir'], requested: positionals });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
