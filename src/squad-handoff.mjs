import { createHash } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, createReadStream, fsyncSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const destinationLevel = 'l02_garbage';
const lockName = '.zonem-host.lock';
const marker = '.zonem-host';
const limit = 512 * 1024 * 1024;
const entry = path => lstatSync(path, { throwIfNoEntry: false });

function requireEvidence(value, message) {
  if (!value) throw Error(message);
}

function lock(path, content = '') {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(path);
    throw error;
  }
  closeSync(fd);
}

async function fingerprint(path) {
  const file = entry(path);
  requireEvidence(file?.isFile() && file.size > 0 && file.size <= limit,
    'Missing, incomplete, or oversized native save file: ' + path);
  const hash = createHash('sha256');
  let size = 0;
  for await (const bytes of createReadStream(path)) {
    size += bytes.length;
    requireEvidence(size <= limit, 'Native checkpoint grew during the handoff.');
    hash.update(bytes);
  }
  requireEvidence(size === file.size, 'Native checkpoint changed during the handoff.');
  return { size, sha256: hash.digest('hex') };
}

// The harness has stopped its original child and verified the tagged native
// export before calling this. Fixed private worker names and a run marker
// prevent using arbitrary installed games or an existing destination.
export async function stageSquadHandoff(root, tag) {
  requireEvidence(typeof tag === 'string' && /^[a-f0-9]{32}$/.test(tag), 'Invalid squad handoff tag.');
  root = realpathSync(root);
  const runMarker = join(root, '.squad-handoff');
  requireEvidence(entry(runMarker)?.isFile() && entry(runMarker).size === 33 &&
    readFileSync(runMarker, 'utf8') === tag + '\n', 'Expected the private squad handoff run marker.');
  const source = join(root, 'worker');
  const destination = join(root, 'garbage-worker');
  requireEvidence([source, destination].every(path => entry(path)?.isDirectory() &&
    entry(join(path, marker))?.isFile()), 'Expected two real, provisioned worker directories.');

  const sourceApp = join(source, 'appdata');
  const sourceSaves = join(sourceApp, 'zonem_saves');
  const sourceIo = join(sourceApp, 'zonem');
  requireEvidence([sourceApp, sourceSaves, sourceIo].every(path => entry(path)?.isDirectory()),
    'Expected the source worker’s local save directories.');
  const receipt = join(sourceIo, 'squad-world-handoff-ready.txt');
  const stem = 'zonem_' + destinationLevel + '_' + tag;
  function validateReceipt() {
    requireEvidence(entry(receipt)?.isFile() && entry(receipt).size === 33 &&
      readFileSync(receipt, 'utf8') === tag + '\n', 'Missing or mismatched native handoff checkpoint receipt.');
  }

  const sourceFence = join(source, lockName);
  const destinationLock = join(destination, lockName);
  const destinationApp = join(destination, 'appdata');
  requireEvidence(!entry(destinationApp), 'The handoff destination must be freshly provisioned.');
  lock(sourceFence, 'Retired by disposable squad handoff ' + tag + '\n');
  let staging, locked = false, committed = false;
  try {
    lock(destinationLock);
    locked = true;
    validateReceipt();
    requireEvidence(!entry(destinationApp), 'The handoff destination already has appdata.');
    staging = mkdtempSync(join(destination, '.squad-handoff-'));
    const saves = join(staging, 'zonem_saves');
    mkdirSync(saves);
    const fingerprints = [];
    for (const ext of ['.scop', '.scoc']) {
      const name = stem + ext;
      const from = join(sourceSaves, name);
      const to = join(saves, name);
      const original = await fingerprint(from);
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      const copied = await fingerprint(to);
      requireEvidence(original.size === copied.size && original.sha256 === copied.sha256,
        'Native checkpoint changed during the handoff copy.');
      const fd = openSync(to, 'r+');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      fingerprints.push(copied);
    }
    validateReceipt();
    const [native, companion] = fingerprints;
    const manifest = { version: 1, level: destinationLevel, stem, ...native, companion };
    writeFileSync(join(saves, 'zonem-' + destinationLevel + '.json'), JSON.stringify(manifest) + '\n',
      { flag: 'wx', flush: true });
    renameSync(staging, destinationApp);
    committed = true;
    return manifest;
  } finally {
    try {
      if (staging && !committed) {
        const saves = join(staging, 'zonem_saves');
        if (entry(saves)) {
          for (const name of [stem + '.scop', stem + '.scoc', 'zonem-' + destinationLevel + '.json'])
            rmSync(join(saves, name), { force: true });
          rmdirSync(saves);
        }
        rmdirSync(staging);
      }
    } finally {
      try {
        if (locked) unlinkSync(destinationLock);
      } finally {
        if (!committed) unlinkSync(sourceFence);
      }
    }
  }
}
