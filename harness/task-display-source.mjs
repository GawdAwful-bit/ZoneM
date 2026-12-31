import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const level = 'l01_escape';
export const taskId = 'task_fanat_training_1';
export const entry = path => lstatSync(path, { throwIfNoEntry: false });
export function requireEvidence(value, message) {
  if (!value) throw Error(message);
}

export function physicalDirectory(path) {
  const absolute = resolve(path);
  requireEvidence(entry(absolute)?.isDirectory() && relative(realpathSync(absolute), absolute) === '',
    'Expected a physical directory: ' + absolute);
  return realpathSync(absolute);
}

function within(parent, child) {
  const suffix = relative(parent, child);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

export function runPaths({ source, training, root }) {
  source = physicalDirectory(source);
  training = physicalDirectory(training);
  const requested = resolve(root);
  root = join(physicalDirectory(dirname(requested)), basename(requested));
  const paths = [source, training, root];
  requireEvidence(paths.every((a, i) => paths.every((b, j) => i === j || !within(a, b))) && !entry(root),
    'Use separate source, completed training, and new output directories');
  for (const path of ['.zonem-host', '.zonem-host.lock', 'appdata/zonem',
    'gamedata/configs/axr_options.ltx.zonem-backup']) {
    requireEvidence(!entry(join(source, path)), 'Use a stopped, clean disposable base Game');
  }
  return { source, training, root };
}

function plainFile(path, max, singleLink = true) {
  const info = entry(path);
  requireEvidence(info?.isFile() && (!singleLink || info.nlink === 1) && info.size > 0 && info.size <= max,
    'Expected a bounded regular file: ' + path);
  return path;
}

const readJson = path => JSON.parse(readFileSync(plainFile(path, 65536), 'utf8'));
const stemPattern = /^zonem_l01_escape_[a-f0-9]{32}$/;
const epochPattern = /^\d{29}$/;
const digest = row => Number.isSafeInteger(row?.size) && row.size > 0 &&
  row.size <= 512 * 1024 * 1024 && /^[a-f0-9]{64}$/.test(row.sha256 ?? '');

export function selectTaskCheckpoint(manifest, stem) {
  requireEvidence(stemPattern.test(stem ?? '') && manifest?.version === 1 && manifest.level === level &&
    stemPattern.test(manifest.stem ?? '') && manifest.stem !== manifest.previous?.stem,
    'Invalid retained Cordon save manifest');
  const saved = manifest.stem === stem ? manifest : manifest.previous;
  requireEvidence(saved?.stem === stem && saved.version === 1 && saved.level === level && digest(saved) &&
    digest(saved.companion), 'The exact training checkpoint and Marshal companion must still be retained');
  const { version, size, sha256, companion } = saved;
  return { version, level, stem, size, sha256, companion: { size: companion.size, sha256: companion.sha256 } };
}

export function loadTrainingArtifacts(root) {
  const summary = readJson(join(root, 'training-report.json'));
  const native = physicalDirectory(join(root, 'native'));
  const report = readJson(join(native, 'report.json'));
  const worker = physicalDirectory(join(native, 'restore-worker'));
  plainFile(join(worker, '.zonem-host'), 128);
  const source = report.accepted?.bootEpoch, loaded = report.restored?.bootEpoch;
  requireEvidence(summary.passed === true && summary.ownerOnly === true && summary.boots === 2 && summary.players === 2 &&
    report.passed === true && report.task === taskId && summary.checkpoint === report.checkpoint &&
    epochPattern.test(source ?? '') && epochPattern.test(loaded ?? '') && source !== loaded,
    'Expected completed native training and recovery reports from the same run');
  const assertStopped = () => {
    requireEvidence(!entry(join(worker, '.zonem-host.lock')), 'The verified source worker must be stopped');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      requireEvidence(!entry(join(root, 'training.sqlite' + suffix)), 'The training SQLite output must be closed');
    }
  };
  assertStopped();
  const saves = physicalDirectory(join(physicalDirectory(join(worker, 'appdata')), 'zonem_saves'));
  const manifest = join(saves, 'zonem-' + level + '.json');
  const checkpoint = selectTaskCheckpoint(readJson(manifest), summary.checkpoint);
  return { checkpoint, source, loaded, assertStopped, saves, manifest,
    dbPath: plainFile(join(root, 'training.sqlite'), 64 * 1024 * 1024) };
}

export async function stageTaskCheckpoint(artifacts, destination) {
  const { checkpoint, saves, manifest, assertStopped } = artifacts;
  assertStopped();
  const app = join(destination, 'appdata');
  const target = join(app, 'zonem_saves');
  mkdirSync(app);
  mkdirSync(target);
  for (const [ext, expected] of [['.scop', checkpoint], ['.scoc', checkpoint.companion]]) {
    const name = checkpoint.stem + ext;
    const output = join(target, name);
    copyFileSync(plainFile(join(saves, name), expected.size), output, constants.COPYFILE_EXCL);
    const hash = createHash('sha256');
    let size = 0;
    for await (const bytes of createReadStream(output)) {
      size += bytes.length;
      hash.update(bytes);
    }
    requireEvidence(size === expected.size && hash.digest('hex') === expected.sha256,
      'The copied native checkpoint did not match its committed fingerprint');
  }
  assertStopped();
  const current = selectTaskCheckpoint(readJson(manifest), checkpoint.stem);
  requireEvidence(JSON.stringify(current) === JSON.stringify(checkpoint), 'The source checkpoint changed during copying');
  writeFileSync(join(target, basename(manifest)), JSON.stringify(checkpoint) + '\n', { flag: 'wx' });
}

export function trainingIdentities(db, artifacts) {
  const worldId = db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value;
  const players = db.prepare('SELECT player,character_id,level FROM characters ORDER BY player').all();
  const confirmed = db.prepare('SELECT character,source,loaded,checkpoint FROM native_training').all();
  requireEvidence(/^[a-f0-9]{32}$/.test(worldId ?? '') && players.length === 2 &&
    players.every((row, i) => row.player === ['alpha', 'bravo'][i] && row.level === level &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.character_id)) &&
    players[0].character_id !== players[1].character_id &&
    confirmed.length === 1 && confirmed[0].character === players[0].character_id &&
    confirmed[0].source === artifacts.source && confirmed[0].loaded === artifacts.loaded &&
    confirmed[0].checkpoint === artifacts.checkpoint.stem,
    'Training receipt does not bind the exact native checkpoint to the expected owner');
  return { worldId, alpha: players[0].character_id, bravo: players[1].character_id };
}
