import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { prepareGame } from '../launcher/controller.mjs';

const marker = '.zonem-host';
const lockName = marker + '.lock';
const hostScript = 'zonem_host.script';
const zoneFile = 'worker-level.txt';
const savedFile = 'worker-saved.txt';
const mailboxes = ['target-status.txt','targets.txt','attacks.txt','population-out.txt', 'commands.txt', 'quit.txt', 'inventory.txt', 'results.txt', 'worker-error.txt', zoneFile, savedFile];
const executable = join('bin', 'AnomalyDX11.exe');
const startLocations = new Map([['l01_escape', 'rookie_village'], ['l02_garbage', 'train_hangar'], ['l03_agroprom','factory_complex'], ['k01_darkscape','dasc_sawwill']]);
const maxSaveBytes = 512 * 1024 * 1024;
const saveStem = /^zonem_(l01_escape|l02_garbage|l03_agroprom|k01_darkscape)_[0-9a-f]{32}$/;
const saveExtensions = ['.scop', '.scoc', '.dds'];

const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

function requireFile(path) {
  if (!entry(path)?.isFile()) throw Error(`Expected a regular file at ${path}`);
}

function directory(path) {
  const info = entry(path);
  if (!info) mkdirSync(path);
  else if (!info.isDirectory()) throw Error(`Expected a real directory at ${path}`);
  return path;
}

function gameLayout(root) {
  requireFile(join(root, executable));
  const layoutPath = join(root, 'fsgame.ltx');
  requireFile(layoutPath);
  const layout = readFileSync(layoutPath, 'latin1');
  const appdata = /^\s*\$app_data_root\$\s*=([^\r\n]+)/mi.exec(layout);
  if (appdata) {
    const fields = appdata[1].split(';', 1)[0].split('|').map((field) => field.trim());
    if (!/^(?:\.\/|\.\\)?appdata[\\/]?$/i.test(fields.at(-1)) ||
        (fields.length > 3 && fields.at(-2).toLowerCase() !== '$fs_root$'))
      throw Error('Expected a game-local appdata directory in fsgame.ltx.');
  }
  if (!entry(join(root, 'db'))?.isDirectory()) throw Error('Expected an unpacked launcher Game directory.');
}

function copyGame(source, destination, parts = []) {
  for (const name of readdirSync(source)) {
    const lower = name.toLowerCase();
    if (/^zonem.*\.script$/i.test(name) || (!parts.length &&
      ['appdata', marker, lockName, 'zonem-fs.ltx'].includes(lower))) continue;
    const from = join(source, name);
    const to = join(destination, name);
    const info = lstatSync(from);
    if (info.isDirectory()) {
      mkdirSync(to);
      copyGame(from, to, [...parts, lower]);
      continue;
    }
    if (!info.isFile()) throw Error(`Game contains a link or special file: ${from}`);
    if (parts[0] === 'db' && /\.db[0-9a-z]*$/i.test(name) && info.size >= 16 * 1024 * 1024) {
      try {
        linkSync(from, to);
        continue;
      } catch (error) {
        if (!['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS', 'EINVAL'].includes(error.code))
          throw error;
      }
    }
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
}

export function provisionWorker(sourceGame, destination) {
  const source = realpathSync(resolve(sourceGame));
  gameLayout(source);
  if (entry(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup')))
    throw Error('Close the launcher game session and restore its settings before copying Game.');
  const requested = resolve(destination);
  let parent = dirname(requested);
  while (!entry(parent)) parent = dirname(parent);
  const root = join(realpathSync(parent), relative(parent, requested));
  const fromSource = relative(source, root);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep)))
    throw Error('Place the worker directory outside the launcher Game directory.');
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root);
  try {
    copyGame(source, root);
    writeFileSync(join(root, marker), 'ZoneM host worker\n', { flag: 'wx' });
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 2 });
    throw error;
  }
}

function installScript(scripts,hostScript) {
  const source = fileURLToPath(new URL(hostScript, import.meta.url));
  requireFile(source);
  const staged = mkdtempSync(join(scripts, '.zonem-host-'));
  try {
    const script = join(staged, hostScript);
    copyFileSync(source, script, constants.COPYFILE_EXCL);
    // Replace the directory entry, keeping any other hard links to the old file intact.
    renameSync(script, join(scripts, hostScript));
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

async function waitForExit(exited, timeout) {
  const timer = new AbortController();
  try {
    return await Promise.race([exited.then(() => true), delay(timeout, false, { signal: timer.signal })]);
  } finally {
    timer.abort();
  }
}

function fingerprint(save, flush = false) {
  const info = entry(save);
  if (!info?.isFile() || info.size < 1 || info.size > maxSaveBytes)
    throw Error(`Expected a nonempty native save of at most 512 MiB at ${save}`);
  const fd = openSync(save, flush ? 'r+' : 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    for (let count; (count = readSync(fd, buffer)) > 0;) {
      size += count;
      if (size > info.size) throw Error(`Native save changed while reading: ${save}`);
      hash.update(buffer.subarray(0, count));
    }
    if (size !== info.size) throw Error(`Native save changed while reading: ${save}`);
    if (flush) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { size, sha256: hash.digest('hex') };
}

function readSaveJson(path) {
  const info = entry(path);
  if (!info) return;
  if (!info.isFile() || info.size > 2048) throw Error(`Invalid save metadata file: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw Error(`Could not read save metadata: ${path}`, { cause: error });
  }
}

function writeSaveJson(path, value) {
  const temporary = path + '.tmp';
  if (entry(temporary)) {
    requireFile(temporary);
    unlinkSync(temporary);
  }
  writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', flush: true });
  renameSync(temporary, path);
}

function belongsToLevel(stem, level) {
  const match = typeof stem === 'string' && saveStem.exec(stem);
  return match?.[0] === stem && match?.[1] === level;
}

function validSaveDigest(file) {
  return Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= maxSaveBytes &&
    typeof file.sha256 === 'string' && file.sha256.length === 64 && /^[0-9a-f]+$/.test(file.sha256);
}

function saveRecord(record, level) {
  if (record?.version !== 1 || record.level !== level || !belongsToLevel(record.stem, level) ||
    !validSaveDigest(record) || (record.companion !== null && !validSaveDigest(record.companion)))
    throw Error('Invalid save name, version, level or fingerprint.');
  const { version, stem, size, sha256, companion } = record;
  return { version, level, stem, size, sha256, companion };
}

function readSaveManifest(manifest, level) {
  const raw = readSaveJson(manifest);
  if (raw === undefined) return;
  const saved = saveRecord(raw, level);
  if (raw.previous !== undefined) {
    saved.previous = saveRecord(raw.previous, level);
    if (saved.stem === saved.previous.stem) throw Error('Current and previous saves share the same generation.');
  }
  return saved;
}

function resumeSave(saves, manifest, level) {
  try {
    const saved = readSaveManifest(manifest, level);
    if (!saved) return;
    const actual = fingerprint(join(saves, saved.stem + '.scop'));
    if (actual.size !== saved.size || actual.sha256 !== saved.sha256) throw Error('Native save checksum mismatch.');
    const companion = join(saves, saved.stem + '.scoc');
    if (saved.companion !== null) {
      const sidecar = fingerprint(companion);
      if (sidecar.size !== saved.companion?.size || sidecar.sha256 !== saved.companion?.sha256)
        throw Error('Script save checksum mismatch.');
    } else if (entry(companion)) {
      throw Error('Unexpected script save beside the verified native save.');
    }
    return saved;
  } catch (error) {
    throw Error(`Cannot resume worker from ${manifest}: ${error.message}`, { cause: error });
  }
}

function finishSaveCleanup(saves, journal, level, current) {
  const recorded = readSaveJson(journal);
  if (recorded === undefined) return;
  if (recorded?.version !== 1 || recorded.level !== level ||
    !belongsToLevel(recorded.pending, level) ||
    (recorded.base !== null && !belongsToLevel(recorded.base, level)) ||
    (recorded.retired !== null && !belongsToLevel(recorded.retired, level)) ||
    (recorded.pending === recorded.base || recorded.pending === recorded.retired) ||
    (recorded.retired !== null && (recorded.base === null || recorded.retired === recorded.base)))
    throw Error(`Invalid worker save cleanup journal: ${journal}`);

  // The manifest rename is the commit point. A crash can leave the same
  // cleanup intent beside either the old manifest or the newly committed one.
  const baseIsCurrent = (current?.stem ?? null) === recorded.base &&
    (current?.previous?.stem ?? null) === recorded.retired;
  const pendingIsCurrent = current?.stem === recorded.pending &&
    (current.previous?.stem ?? null) === recorded.base;
  if (!baseIsCurrent && !pendingIsCurrent)
    throw Error(`Worker cleanup journal does not match the committed save: ${journal}`);

  const obsolete = pendingIsCurrent ? recorded.retired : recorded.pending;
  if (obsolete) {
    for (const ext of saveExtensions) {
      const path = join(saves, obsolete + ext);
      const info = entry(path);
      if (!info) continue;
      if (!info.isFile()) throw Error(`Cannot clean up a non-regular worker save file: ${path}`);
      unlinkSync(path);
    }
  }
  unlinkSync(journal);
}

function commitSave(saves, manifest, level, stem, dir, current) {
  const receipt = join(dir, savedFile);
  const info = entry(receipt);
  const acknowledged = info?.isFile() && info.size <= 96 && readFileSync(receipt, 'utf8');
  if (acknowledged !== `${stem} marshal\n` && acknowledged !== `${stem} native\n`)
    throw Error(`The worker did not validate its ${level} save. The previous save was preserved.`);
  const data = fingerprint(join(saves, stem + '.scop'), true);
  const companionPath = join(saves, stem + '.scoc');
  const companion = acknowledged === `${stem} marshal\n` || entry(companionPath)
    ? fingerprint(companionPath, true)
    : null;
  const next = { version: 1, level, stem, ...data, companion };
  if (current) next.previous = saveRecord(current, level);
  writeSaveJson(manifest, next);
  return next;
}

export async function startWorker(root, { level = 'l01_escape', persist = false } = {}) {
  const location = startLocations.get(level);
  if (!location) throw Error('Unsupported worker level');
  if (typeof persist !== 'boolean') throw Error('Worker persist must be a boolean.');
  const game = realpathSync(resolve(root));
  requireFile(join(game, marker));
  gameLayout(game);
  if (!entry(join(game, 'bin'))?.isDirectory()) throw Error('Expected a real worker bin directory.');
  const lock = join(game, lockName);
  closeSync(openSync(lock, 'wx', 0o600));
  let boot, child, dir, saves, manifest, journal, current;
  const cleanup = () => {
    try {
      boot?.restore();
    } finally {
      unlinkSync(lock);
    }
  };
  try {
    const app = directory(join(game, 'appdata'));
    dir = directory(join(app, 'zonem'));
    saves = directory(join(app, 'zonem_saves'));
    manifest = join(saves, `zonem-${level}.json`);
    journal = join(saves, `.zonem-${level}-cleanup.json`);
    if (persist) {
      current = resumeSave(saves, manifest, level);
      finishSaveCleanup(saves, journal, level, current);
    }
    const resume = current?.stem;
    directory(join(app, 'screenshots'));
    const gamedata = directory(join(game, 'gamedata'));
    const configs = directory(join(gamedata, 'configs'));
    for (const file of [hostScript, 'zonem_targets.script']) installScript(directory(join(gamedata, 'scripts')),file);
    for (const name of mailboxes) rmSync(join(dir, name), { force: true });
    rmSync(join(game, 'zonem-fs.ltx'), { force: true });
    boot = prepareGame(game);
    if (resume || level !== 'l01_escape') {
      const settings = join(configs, 'axr_options.ltx');
      const original = readFileSync(settings, 'utf8');
      // Clear new-game options on load so stock callbacks cannot reapply the starting kit or spawn.
      const updated = resume
        ? original.replace(/^\[character_creation\][^\r\n]*(?:\r?\n(?!\[)[^\r\n]*)*/m, '')
        : original.replace(/^new_game_map[ \t]*=[ \t]*rookie_village(?=\r?$)/m, `new_game_map = ${location}`);
      if (updated === original) throw Error('Could not configure the stock worker startup settings.');
      writeFileSync(settings, updated);
    }
    if (resume) {
      const launch = boot.args.indexOf('server(all/single/alife/new)');
      if (launch === -1) throw Error('Could not configure the stock worker load argument.');
      boot.args[launch] = `server(${resume}/single/alife/load)`;
    }
    writeFileSync(join(dir, zoneFile), level + '\n', { flag: 'wx' });
    child = spawn(join(game, executable), boot.args, { cwd: game, windowsHide: true, stdio: 'ignore' });
  } catch (error) {
    cleanup();
    throw error;
  }

  let cleanupError, saveError, requestedSave, forced = false;
  const exited = new Promise((done) => {
    // close also fires when spawn fails, after the error event.
    child.once('close', (code, signal) => {
      try {
        if (requestedSave) {
          if (forced || code !== 0 || signal)
            throw Error(`The ${level} worker did not exit cleanly. The previous save was preserved.`);
          current = commitSave(saves, manifest, level, requestedSave, dir, current);
        }
      } catch (error) {
        saveError ??= error;
      }
      // Reclaim failed attempts too, but only after the process has stopped.
      try {
        if (requestedSave) finishSaveCleanup(saves, journal, level, current);
      } catch (error) {
        saveError = saveError ? new AggregateError([saveError, error], saveError.message) : error;
      }
      try {
        cleanup();
      } catch (error) {
        cleanupError = error;
        process.emitWarning(error);
      } finally {
        done();
      }
    });
  });
  try {
    await new Promise((ready, fail) => {
      child.once('spawn', ready);
      child.on('error', fail);
    });
  } catch (error) {
    await exited;
    throw error;
  }

  let stopping;
  async function stop() {
    return (stopping ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (persist) {
            const stem = `zonem_${level}_${randomUUID().replaceAll('-', '')}`;
            if (saveExtensions.some((extension) => entry(join(saves, stem + extension))))
              throw Error(`The new worker save name is already in use: ${stem}`);
            writeSaveJson(journal, {
              version: 1, level, pending: stem, base: current?.stem ?? null, retired: current?.previous?.stem ?? null,
            });
            requestedSave = stem;
          }
          writeFileSync(join(dir, 'quit.txt'), requestedSave ? `save ${requestedSave}\n` : 'quit\n', { flag: 'wx' });
        } catch (error) {
          if (persist || error.code !== 'EEXIST') {
            forced = true;
            saveError = error;
            child.kill();
          }
        }
        if (!(await waitForExit(exited, persist ? 30000 : 5000))) {
          forced = true;
          child.kill();
        }
        if (!(await waitForExit(exited, 5000))) {
          throw Error('The worker did not exit after termination.');
        }
      } else {
        await exited;
        if (persist) throw Error(`The ${level} worker exited before a save could be requested. The previous save was preserved.`);
      }
      if (saveError || cleanupError) throw saveError ?? cleanupError;
    })());
  }
  return { dir, stop, child };
}

if (import.meta.main) {
  const [command, source, destination, ...extra] = process.argv.slice(2);
  try {
    if (command !== 'setup' || !source || !destination || extra.length)
      throw Error('Usage: node worker.mjs setup <sourceGame> <destination>');
    console.log(`Worker game created at ${provisionWorker(source, destination)}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
