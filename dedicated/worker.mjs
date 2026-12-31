import { spawn } from 'node:child_process';
import {
  closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { prepareGame } from '../launcher/controller.mjs';

const marker = '.zonem-host';
const lockName = marker + '.lock';
const hostScript = 'zonem_host.script';
const zoneFile = 'worker-level.txt';
const mailboxes = ['population-out.txt', 'commands.txt', 'quit.txt', 'inventory.txt', 'results.txt', 'worker-error.txt', zoneFile];
const executable = join('bin', 'AnomalyDX11.exe');
const startLocations = new Map([['l01_escape', 'rookie_village'], ['l02_garbage', 'train_hangar']]);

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

function installScript(scripts) {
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

export async function startWorker(root, { level = 'l01_escape' } = {}) {
  const location = startLocations.get(level);
  if (!location) throw Error('Worker level must be l01_escape or l02_garbage.');
  const game = realpathSync(resolve(root));
  requireFile(join(game, marker));
  gameLayout(game);
  if (!entry(join(game, 'bin'))?.isDirectory()) throw Error('Expected a real worker bin directory.');
  const lock = join(game, lockName);
  closeSync(openSync(lock, 'wx', 0o600));
  let boot, child, dir;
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
    directory(join(app, 'zonem_saves'));
    directory(join(app, 'screenshots'));
    const gamedata = directory(join(game, 'gamedata'));
    const configs = directory(join(gamedata, 'configs'));
    installScript(directory(join(gamedata, 'scripts')));
    for (const name of mailboxes) rmSync(join(dir, name), { force: true });
    rmSync(join(game, 'zonem-fs.ltx'), { force: true });
    boot = prepareGame(game);
    if (level !== 'l01_escape') {
      // Stock character creation consumes this section on the actor's first update.
      const settings = join(configs, 'axr_options.ltx');
      const original = readFileSync(settings, 'utf8');
      const updated = original.replace(/^new_game_map[ \t]*=[ \t]*rookie_village(?=\r?$)/m, `new_game_map = ${location}`);
      if (updated === original) throw Error('Could not configure the stock worker starting location.');
      writeFileSync(settings, updated);
    }
    writeFileSync(join(dir, zoneFile), level + '\n', { flag: 'wx' });
    child = spawn(join(game, executable), boot.args, { cwd: game, windowsHide: true, stdio: 'ignore' });
  } catch (error) {
    cleanup();
    throw error;
  }

  let cleanupError;
  const exited = new Promise((done) => {
    // close also fires when spawn fails, after the error event.
    child.once('close', () => {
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
          writeFileSync(join(dir, 'quit.txt'), 'quit\n', { flag: 'wx' });
        } catch (error) {
          if (error.code !== 'EEXIST') child.kill();
        }
        if (!(await waitForExit(exited, 5000))) child.kill();
        if (!(await waitForExit(exited, 5000))) throw Error('The worker did not exit after termination.');
      } else {
        await exited;
      }
      if (cleanupError) throw cleanupError;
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
