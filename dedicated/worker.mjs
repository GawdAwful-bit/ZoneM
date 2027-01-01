import {surfaceMaps,surfaceLevels} from '../src/maps.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { prepareGame } from '../launcher/controller.mjs';

const marker = '.zonem-host';
const lockName = marker + '.lock';
const hostScript = 'zonem_host.script';
const epochFile = 'worker-epoch.txt';
const zoneFile = 'worker-level.txt';
const savedFile = 'worker-saved.txt';
const snapshotFile = 'snapshot.txt';
const snapshotReceipt = 'worker-snapshot-saved.txt';
const mailboxes = ['clock-mode.txt','clock-target.txt','clock-target.txt.tmp','clock-sample.txt','squad-epoch.txt','squad-enroll.txt','duel-watch.txt','duel-sample.txt','level-graph.bin','target-status.txt','targets.txt','attacks.txt','population-out.txt', 'commands.txt', 'quit.txt', 'inventory.txt', 'results.txt', 'worker-error.txt', zoneFile, epochFile, savedFile, snapshotFile, snapshotReceipt];
const executable = join('bin', 'AnomalyDX11.exe');
const startLocations = new Map(surfaceLevels.map(level=>[level,surfaceMaps[level].label]));
const maxSaveBytes = 512 * 1024 * 1024;
const saveTimeoutMs = 30000;
const savedExitGraceMs = 15000;
const saveStem = new RegExp('^zonem_('+surfaceLevels.join('|')+')_[0-9a-f]{32}$');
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

async function fingerprint(save, flush = false) {
  const info = entry(save);
  if (!info?.isFile() || info.size < 1 || info.size > maxSaveBytes)
    throw Error(`Expected a nonempty native save of at most 512 MiB at ${save}`);
  const file = await open(save, flush ? 'r+' : 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    for (;;) {
      const { bytesRead } = await file.read(buffer);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > info.size) throw Error(`Native save changed while reading: ${save}`);
      hash.update(buffer.subarray(0, bytesRead));
    }
    const after = await file.stat();
    if (size !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ino !== info.ino)
      throw Error(`Native save changed while reading: ${save}`);
    if (flush) await file.sync();
  } finally {
    await file.close();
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

async function resumeSave(saves, manifest, level) {
  try {
    const saved = readSaveManifest(manifest, level);
    if (!saved) return;
    await verifyGeneration(saves, saved);
    return saved;
  } catch (error) {
    throw Error(`Cannot resume worker from ${manifest}: ${error.message}`, { cause: error });
  }
}

async function verifyGeneration(saves, saved) {
  const actual = await fingerprint(join(saves, saved.stem + '.scop'));
  if (actual.size !== saved.size || actual.sha256 !== saved.sha256) throw Error('Native save checksum mismatch.');
  const companion = join(saves, saved.stem + '.scoc');
  if (saved.companion !== null) {
    const sidecar = await fingerprint(companion);
    if (sidecar.size !== saved.companion.size || sidecar.sha256 !== saved.companion.sha256)
      throw Error('Script save checksum mismatch.');
  } else if (entry(companion)) {
    throw Error('Unexpected script save beside the verified native save.');
  }
}

function acquireWorkerLock(lock) {
  try {
    closeSync(openSync(lock, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Object.assign(Error(
      `Worker is locked: ${lock}. The previous server or native process may still be running. ` +
      'Leave the lock in place and use worker.mjs recover-save to copy committed saves to a fresh worker.',
      { cause: error },
    ), { code: 'EEXIST' });
  }
}

function containsDirectory(root, path) {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function lockIdentity(path) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info?.isFile()) throw Error(`Expected a regular worker lock at ${path}`);
  return [info.dev, info.ino, info.birthtimeNs].join(':');
}

// Leave the old lock, live mailboxes, and unfinished generations untouched.
export async function recoverWorkerSave(sourceRoot, freshRoot, { level = 'l01_escape' } = {}) {
  if (!startLocations.has(level)) throw Error('Unsupported worker level');
  const source = realpathSync(resolve(sourceRoot));
  const fresh = realpathSync(resolve(freshRoot));
  if (containsDirectory(source, fresh) || containsDirectory(fresh, source))
    throw Error('Use separate source and destination worker directories.');
  requireFile(join(source, marker));
  requireFile(join(fresh, marker));
  gameLayout(fresh);
  const sourceLock = join(source, lockName);
  const sourceIdentity = lockIdentity(sourceLock);
  const sourceApp = join(source, 'appdata');
  const sourceSaves = join(sourceApp, 'zonem_saves');
  if (!entry(sourceApp)?.isDirectory() || !entry(sourceSaves)?.isDirectory())
    throw Error('The locked worker has no real native save directory.');
  const name = `zonem-${level}.json`;
  const manifest = join(sourceSaves, name);
  const saved = readSaveManifest(manifest, level);
  if (!saved) throw Error(`The locked worker has no committed save for ${level}.`);

  const app = join(fresh, 'appdata');
  const lock = join(fresh, lockName);
  acquireWorkerLock(lock);
  let staging, createdApp = false, installed = false;
  try {
    if (entry(app)) throw Error('Recover into a freshly provisioned worker without an appdata directory.');
    staging = mkdtempSync(join(fresh, '.zonem-recovery-'));
    const stagedSaves = join(staging, 'zonem_saves');
    mkdirSync(stagedSaves, { mode: 0o700 });
    for (const generation of [saved, saved.previous].filter(Boolean)) {
      const companion = join(sourceSaves, generation.stem + '.scoc');
      if (generation.companion === null && entry(companion))
        throw Error('Unexpected script save beside the verified native save.');
      for (const ext of generation.companion ? ['.scop', '.scoc'] : ['.scop']) {
        const from = join(sourceSaves, generation.stem + ext);
        requireFile(from);
        const expected = ext === '.scop' ? generation : generation.companion;
        if (entry(from).size !== expected.size) throw Error(`Committed save size mismatch: ${from}`);
        copyFileSync(from, join(stagedSaves, generation.stem + ext), constants.COPYFILE_EXCL);
      }
      await verifyGeneration(stagedSaves, generation);
    }
    if (lockIdentity(sourceLock) !== sourceIdentity ||
      JSON.stringify(readSaveManifest(manifest, level)) !== JSON.stringify(saved))
      throw Error('The source worker changed its committed save during recovery. Retry after it stops.');
    writeSaveJson(join(stagedSaves, name), saved);
    mkdirSync(app, { mode: 0o700 });
    createdApp = true;
    renameSync(stagedSaves, join(app, 'zonem_saves'));
    installed = true;
    return { directory: fresh, level, stem: saved.stem, previous: saved.previous?.stem ?? null };
  } finally {
    try {
      try {
        if (staging) rmSync(staging, { recursive: true, force: true });
      } finally {
        if (createdApp && !installed) rmdirSync(app);
      }
    } finally {
      unlinkSync(lock);
    }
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
    (recorded.retired !== null && (recorded.base === null || recorded.retired === recorded.base)) ||
    (recorded.abandoned !== undefined && (!belongsToLevel(recorded.abandoned, level) ||
      [recorded.pending, recorded.base, recorded.retired].includes(recorded.abandoned))))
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
  for (const stem of [obsolete, recorded.abandoned].filter(Boolean)) {
    for (const ext of saveExtensions) {
      const path = join(saves, stem + ext);
      const info = entry(path);
      if (!info) continue;
      if (!info.isFile()) throw Error(`Cannot clean up a non-regular worker save file: ${path}`);
      unlinkSync(path);
    }
  }
  unlinkSync(journal);
}

function readReceipt(receipt) {
  const info = entry(receipt);
  if (info?.isFile() && info.size <= 96) return readFileSync(receipt, 'utf8');
}

function finalSaveMode(receipt, stem) {
  const acknowledged = readReceipt(receipt);
  if (acknowledged === `${stem} marshal\n`) return 'marshal';
  if (acknowledged === `${stem} native\n`) return 'native';
}

async function fingerprintGeneration(saves, level, stem, mode, current) {
  const data = await fingerprint(join(saves, stem + '.scop'), true);
  const companionPath = join(saves, stem + '.scoc');
  const companion = mode === 'marshal' || entry(companionPath)
    ? await fingerprint(companionPath, true)
    : null;
  const next = { version: 1, level, stem, ...data, companion };
  if (current) next.previous = saveRecord(current, level);
  return next;
}

export async function startWorker(root, { level = 'l01_escape', persist = false, spawnPath, peerBones = false, peerVision = false, squadTracking = false, squadEnrollment = false, workerClock = 'off', authorizeBoot, recoverReceipts } = {}) {
  const location = startLocations.get(level);
  if (!location) throw Error('Unsupported worker level');
  if (typeof persist !== 'boolean') throw Error('Worker persist must be a boolean.');
  if (recoverReceipts !== undefined && (!persist || typeof recoverReceipts !== 'function'))
    throw Error('Native receipt recovery requires a persistent worker and a recovery function.');
  if (!['off','observe','align'].includes(workerClock)) throw Error('Invalid worker clock policy');
  if (typeof squadEnrollment !== 'boolean' || (squadEnrollment && !squadTracking)) throw Error('Squad enrollment requires squad tracking.');
  if (typeof squadTracking !== 'boolean' || (squadTracking && !persist)) throw Error('Squad tracking requires a persistent worker.');
  if (typeof peerVision !== 'boolean') throw Error('Worker peerVision must be a boolean.');
  if (typeof peerBones !== 'boolean' || (peerBones && !peerVision && process.env.ZONEM_WORKER_PEER_SCHEDULE !== '1'))
    throw Error('The peer bone experiment requires the peer scheduler');
  const game = realpathSync(resolve(root));
  requireFile(join(game, marker));
  gameLayout(game);
  if (!entry(join(game, 'bin'))?.isDirectory()) throw Error('Expected a real worker bin directory.');
  const lock = join(game, lockName);
  acquireWorkerLock(lock);
  let boot, child, dir, saves, manifest, journal, current, epoch;
  const enrollment = squadEnrollment ? randomBytes(12).toString('hex') : undefined;
  let overlay;
  const cleanup = () => {
    try {
      try { boot?.restore(); } finally { if(overlay) unlinkSync(overlay); }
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
      current = await resumeSave(saves, manifest, level);
      if (recoverReceipts && recoverReceipts({ dir, level, checkpoint: current && {
        stem: current.stem, marshaled: current.companion !== null,
      } }) !== true) throw Error('Native receipt recovery did not authorize mailbox reset');
      finishSaveCleanup(saves, journal, level, current);
      for (const path of [manifest + '.tmp', journal + '.tmp']) {
        if (!entry(path)) continue;
        requireFile(path);
        unlinkSync(path);
      }
    }
    const resume = current?.stem;
    directory(join(app, 'screenshots'));
    const gamedata = directory(join(game, 'gamedata'));
    const configs = directory(join(gamedata, 'configs'));
    if (!resume && surfaceMaps[level].overlay) {
      // The isolated new-game worker reads this section before player admission.
      // Never overwrite an existing plugin or touch the source game.
      const startFile=join(directory(join(configs,'plugins')),'new_game_start_locations.ltx');
      const [lvid,gvid,x,y,z]=surfaceMaps[level].overlay;
      const content=['['+location+']','lvid = '+lvid,'gvid = '+gvid,'x = '+x,'y = '+y,'z = '+z,''].join('\r\n');
      writeFileSync(startFile,content,{flag:'wx'});
      overlay=startFile;
    }
    for (const file of [hostScript, 'zonem_targets.script']) installScript(directory(join(gamedata, 'scripts')),file);
    if (squadTracking) installScript(directory(join(gamedata, 'scripts')), 'zonem_squad_publication.script');
    for (const name of mailboxes) rmSync(join(dir, name), { force: true });
    if (spawnPath) {
      const {loadLevelCrossTable} = await import('../src/portals.mjs');
      writeFileSync(join(dir,'level-graph.bin'),loadLevelCrossTable(spawnPath,level),{flag:'wx'});
    }
    rmSync(join(game, 'zonem-fs.ltx'), { force: true });
    boot = prepareGame(game, { worker: true });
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
    // Independent level processes can start in the same second with matching engine IDs.
    epoch = BigInt('0x' + randomBytes(12).toString('hex')).toString().padStart(29, '0');
    writeFileSync(join(dir, epochFile), epoch + '\n', {flag:'wx'});
    if (workerClock!=='off') writeFileSync(join(dir,'clock-mode.txt'),workerClock+' '+epoch+(workerClock==='align' && !resume?' fresh':'')+'\n',{flag:'wx'});
    if (squadTracking) writeFileSync(join(dir, 'squad-epoch.txt'), epoch + '\n', {flag:'wx'});
    if (enrollment) writeFileSync(join(dir, 'squad-enroll.txt'), epoch + ' ' + enrollment + '\n', {flag:'wx'});
    // An opt-in controller can bind a checkpoint or a one-shot native action
    // to this exact process namespace while the worker lock is held.
    if (authorizeBoot!==undefined && authorizeBoot({level,epoch})!==true)
      throw Error('Native worker boot was not authorized');
    writeFileSync(join(dir, zoneFile), level + '\n', { flag: 'wx' });
    if (peerBones) boot.args.unshift('-zonem_peer_bones');
    child = spawn(join(game, executable), boot.args, {
      cwd: game, windowsHide: true, stdio: 'ignore',
      // Only the separately compiled worker experiment understands this flag.
      env: {
        ...process.env,ZONEM_WORKER_MODE:'1',
        // Keep the experiment local to this child. Older stock engines ignore the flags.
        ...(peerVision && {ZONEM_WORKER_ACTIVE_OBJECTS:'0',ZONEM_WORKER_PEER_SCHEDULE:'1',ZONEM_WORKER_PEER_LIGHT:'1'}),
      },
    });
  } catch (error) {
    cleanup();
    throw error;
  }

  let cleanupError, saveError, requestedSave, abandonedSnapshot, forced = false, closed = false;
  const finalReceipt = join(dir, savedFile);
  // The stock executable explicitly shows its DX11 window after spawn.
  // Restrict the helper to this child and the exact provisioned executable.
  const windowHelper=fileURLToPath(new URL('./WorkerWindow.exe',import.meta.url));
  if(process.platform==='win32' && child.pid && entry(windowHelper)?.isFile() && process.env.ZONEM_SHOW_WORKER!=='1'){
    const helper=spawn(windowHelper,['-WorkerId',String(child.pid),'-WorkerExe',join(game,executable)],
      {windowsHide:true,stdio:'ignore'});
    const warn=()=>process.emitWarning('Could not hide the stock Monolith worker window.');
    helper.once('error',warn);
    helper.once('exit',code=>{if(code && child.exitCode===null)warn()});
    helper.unref();
  }
  let stopping, snapshotting;
  const running = () => !closed && child.exitCode === null && child.signalCode === null;
  function beginSave(abandoned) {
    const stem = `zonem_${level}_${randomUUID().replaceAll('-', '')}`;
    if ([current?.stem, current?.previous?.stem, abandoned].includes(stem) ||
      saveExtensions.some((extension) => entry(join(saves, stem + extension))))
      throw Error(`The new worker save name is already in use: ${stem}`);
    writeSaveJson(journal, {
      version: 1, level, pending: stem, base: current?.stem ?? null, retired: current?.previous?.stem ?? null,
      ...(abandoned && { abandoned }),
    });
    return stem;
  }
  async function publishSave(stem, mode, live) {
    const next = await fingerprintGeneration(saves, level, stem, mode, current);
    if (live && !running()) throw Error(`The ${level} worker exited during a snapshot. The previous save was preserved.`);
    writeSaveJson(manifest, next);
    current = next;
  }
  const { promise: processClosed, resolve: markClosed } = Promise.withResolvers();
  const exited = new Promise((done) => {
    // close also fires when spawn fails, after the error event.
    child.once('close', async (code, signal) => {
      closed = true;
      markClosed();
      if (snapshotting) await snapshotting.catch(() => {});
      try {
        if (requestedSave) {
          if (forced || code !== 0 || signal)
            throw Error(`The ${level} worker did not exit cleanly. The previous save was preserved.`);
          const mode = finalSaveMode(finalReceipt, requestedSave);
          if (!mode) throw Error(`The worker did not validate its ${level} save. The previous save was preserved.`);
          await publishSave(requestedSave, mode, false);
        }
      } catch (error) {
        saveError ??= error;
      }
      // Reclaim failed attempts too, but only after the process has stopped.
      try {
        if (persist) finishSaveCleanup(saves, journal, level, current);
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

  async function removeSnapshotRequest(request) {
    for (let attempt = 0; !closed; attempt++) {
      try {
        rmSync(request, { force: true });
        return;
      } catch (error) {
        if (attempt === 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
      await delay(50);
    }
  }

  async function captureSnapshot() {
    finishSaveCleanup(saves, journal, level, current);
    const stem = beginSave();
    const request = join(dir, snapshotFile);
    const receipt = join(dir, snapshotReceipt);
    let issued = false, finished = false;
    try {
      const fd = openSync(request, 'wx');
      issued = true;
      try { writeFileSync(fd, `save ${stem}\n`); }
      finally { closeSync(fd); }

      const deadline = performance.now() + saveTimeoutMs;
      while (running()) {
        let acknowledged;
        try { acknowledged = readReceipt(receipt); }
        catch (error) {
          // Monolith may be writing the receipt during this poll.
          if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        }
        if (acknowledged === `${stem} unavailable\n`) {
          finished = true;
          throw Error(`The ${level} worker could not start a live save with script state.`);
        }
        if (acknowledged === `${stem} marshal\n`) {
          finished = true;
          await publishSave(stem, 'marshal', true);
          return { stem };
        }
        if (performance.now() >= deadline)
          throw Error(`Timed out waiting for the ${level} worker snapshot. The previous save was preserved.`);
        await delay(100);
      }
      throw Error(`The ${level} worker exited during a snapshot. The previous save was preserved.`);
    } finally {
      // The close handler owns cleanup once it has released the worker lock.
      if (!closed) {
        if (issued && !finished) abandonedSnapshot = stem;
        try {
          if (issued) await removeSnapshotRequest(request);
        } finally {
          if (!closed && !abandonedSnapshot) finishSaveCleanup(saves, journal, level, current);
        }
      }
    }
  }

  function snapshot() {
    if (!persist) return Promise.reject(Error('Live worker snapshots require persistence.'));
    if (stopping || !running()) return Promise.reject(Error('The worker is stopping or has exited.'));
    if (abandonedSnapshot) return Promise.reject(Error('An earlier live save is unresolved until the worker stops.'));
    snapshotting ??= captureSnapshot().finally(() => { snapshotting = undefined; });
    return snapshotting;
  }

  async function stop() {
    return (stopping ??= (async () => {
      if (snapshotting) await snapshotting.catch(() => {});
      if (running()) {
        try {
          if (persist) requestedSave = beginSave(abandonedSnapshot);
          writeFileSync(join(dir, 'quit.txt'), requestedSave ? `save ${requestedSave}\n` : 'quit\n', { flag: 'wx' });
        } catch (error) {
          if (persist || error.code !== 'EEXIST') {
            forced = true;
            saveError = error;
            child.kill();
          }
        }
        let stopped = await waitForExit(processClosed, persist ? saveTimeoutMs : 5000);
        if (!stopped && !closed && requestedSave && !forced) {
          let mode;
          try { mode = finalSaveMode(finalReceipt, requestedSave); }
          catch {
            // An unreadable receipt cannot authorize extra shutdown time.
          }
          if (mode) stopped = await waitForExit(processClosed, savedExitGraceMs);
        }
        if (!stopped && !closed) {
          forced = true;
          child.kill();
        }
        if (!(await waitForExit(processClosed, 5000))) {
          throw Error('The worker did not exit after termination.');
        }
        await exited;
      } else {
        await exited;
        if (persist) throw Error(`The ${level} worker exited before a save could be requested. The previous save was preserved.`);
      }
      if (saveError || cleanupError) throw saveError ?? cleanupError;
    })());
  }
  return { dir, snapshot, stop, child, ...(squadTracking && {squadEpoch:epoch}), ...(enrollment && {squadEnrollment:enrollment}), ...(workerClock!=='off' && {clockEpoch:epoch}),
    ...(recoverReceipts && {receiptEpoch:epoch}) };
}

if (import.meta.main) {
  const [command, source, destination, ...extra] = process.argv.slice(2);
  try {
    if (command === 'setup' && source && destination && !extra.length) {
      console.log(`Worker game created at ${provisionWorker(source, destination)}`);
    } else if (command === 'recover-save' && source && destination && extra.length <= 1) {
      console.log(JSON.stringify(await recoverWorkerSave(source, destination, { level: extra[0] }), null, 2));
    } else {
      throw Error('Usage: node worker.mjs setup <sourceGame> <destination> | recover-save <lockedWorker> <freshWorker> [level]');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
