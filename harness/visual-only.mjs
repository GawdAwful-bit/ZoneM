import { randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runGame } from './game.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const probeScript = new URL('./visual-only.script', import.meta.url);
const sidecarName = 'zonem-visual-only';
const sidecarFiles = ['request.txt', 'result.txt', 'quit.txt', 'quit-ack.txt'];
// The normal test flag enables these diagnostics without a connected bridge.
// runGame owns actor.txt, rendered.txt and the ordinary bridge files.
const addonDiagnostics = ['sky.txt', 'native-test.txt', 'animations.txt', 'outfits.txt', 'held.txt'];
const stockAliases = {
  $app_data_root$: ['$fs_root$', 'appdata'],
  $arch_dir$: ['$fs_root$', 'db'],
  $game_data$: ['$fs_root$', 'gamedata'],
  $game_scripts$: ['$game_data$', 'scripts'],
  $game_config$: ['$game_data$', 'configs'],
  $logs$: ['$app_data_root$', 'logs'],
  $screenshots$: ['$app_data_root$', 'screenshots'],
  $game_saves$: ['$app_data_root$', 'savedgames'],
};

function plainPath(path, type, optional = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info && optional) return false;
  if (!(type === 'directory' ? info?.isDirectory() : info?.isFile())) {
    throw new Error('Expected a plain ' + type + ' at ' + path);
  }
  return true;
}

function checkStockAliases(filename) {
  const aliases = new Map();
  for (const line of readFileSync(filename, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(\$\w+\$)\s*=([^;]*)/i.exec(line);
    if (!match) continue;
    const alias = match[1].toLowerCase();
    if (aliases.has(alias)) throw new Error('Duplicate fsgame alias ' + alias);
    aliases.set(alias, match[2].split('|').map((field) => field.trim().toLowerCase()));
  }
  if (aliases.has('$fs_root$')) throw new Error('fsgame.ltx redefines the engine root');
  for (const [alias, [parent, folder]] of Object.entries(stockAliases)) {
    const fields = aliases.get(alias);
    if (fields?.[2] !== parent || fields?.[3]?.replace(/[\\/]$/, '') !== folder) {
      throw new Error('Expected stock fsgame alias ' + alias);
    }
  }
}

function checkAssetTree(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) checkAssetTree(path);
    else if (!entry.isFile()) throw new Error('Expected a plain asset at ' + path);
  }
}

export function validateVisualRoot(input) {
  if (!input) throw new Error('Pass an explicit disposable game path with --root');
  const root = resolve(input);
  for (let parent = root; ; parent = dirname(parent)) {
    plainPath(parent, 'directory');
    if (dirname(parent) === parent) break;
  }
  for (const name of ['appdata', 'gamedata']) {
    const path = join(root, name);
    if (plainPath(path, 'directory', true) && readdirSync(path).length !== 0) {
      throw new Error('Expected an empty disposable ' + name + ' at ' + path);
    }
  }
  for (const name of ['db', 'bin']) {
    const path = join(root, name);
    plainPath(path, 'directory');
    checkAssetTree(path);
  }
  plainPath(join(root, 'bin', 'AnomalyDX11.exe'), 'file');
  const config = join(root, 'fsgame.ltx');
  plainPath(config, 'file');
  checkStockAliases(config);
  return root;
}

export function parseVisualReceipt(data, token) {
  const lines = data.split('\n');
  if (lines.length !== 4 || lines[0] !== 'ZM_VISUAL_1 ' + token ||
      lines[2] !== 'END' || lines[3] !== '') return undefined;
  const failure = /^FAIL (.{1,250})$/.exec(lines[1]);
  if (failure) return { error: failure[1] };
  const pass = /^PASS ([1-9]\d{0,6}) (\d{1,2}\.\d{6})$/.exec(lines[1]);
  if (pass && Number(pass[2]) >= 0.4) return { motionMs: Number(pass[1]), headDropMeters: Number(pass[2]) };
  throw new Error('Malformed visual-only probe result');
}

function readIfPresent(path) {
  return plainPath(path, 'file', true) ? readFileSync(path, 'utf8') : '';
}

function unlinkIfPresent(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function waitFor(read, deadline, signal, label) {
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const value = read();
    if (value) return value;
    await sleep(30, null, { signal });
  }
  throw new Error('Timed out waiting for ' + label);
}

async function probeScenario(directory, sidecar, token, report, { timeout, signal, log }) {
  const flag = join(directory, 'test.flag');
  let acknowledged = false;
  try {
    const deadline = Date.now() + timeout;
    const receipt = await waitFor(() => {
      const raw = readIfPresent(join(sidecar, 'result.txt'));
      const outcome = parseVisualReceipt(raw, token);
      if (outcome) writeFileSync(join(report, 'visual-probe.txt'), raw);
      return outcome;
    }, deadline, signal, 'visual-only probe result');
    log('visual-only probe', receipt);
    // Disarm ZoneM diagnostics before asking the Lua callback to quit.
    unlinkIfPresent(flag);
    writeFileSync(join(sidecar, 'quit.txt'), token + '\n', { flag: 'wx' });
    await waitFor(() => readIfPresent(join(sidecar, 'quit-ack.txt')) === token + '\n',
      Date.now() + 5000, signal, 'visual-only quit acknowledgement');
    acknowledged = true;
    if (receipt.error) throw new Error(receipt.error);
    return { probe: receipt };
  } finally {
    unlinkIfPresent(flag);
    if (!acknowledged) await sleep(200);
    for (const name of addonDiagnostics) unlinkIfPresent(join(directory, name));
  }
}

export async function runVisualProbe(rootInput, game = runGame) {
  if (realpathSync(process.cwd()) !== realpathSync(repository)) {
    throw new Error('Run the visual-only probe from the ZoneM checkout root');
  }
  const root = validateVisualRoot(rootInput);
  const app = join(root, 'appdata');
  const scripts = join(root, 'gamedata', 'scripts');
  const sidecar = join(app, sidecarName);
  const script = join(scripts, 'zonem_visual_only_probe.script');
  const token = randomBytes(16).toString('hex');
  const report = mkdtempSync(join(tmpdir(), 'zonem-visual-live-'));
  mkdirSync(app, { recursive: true });
  mkdirSync(sidecar);
  let installed = false;
  try {
    mkdirSync(scripts, { recursive: true });
    writeFileSync(script, readFileSync(probeScript), { flag: 'wx' });
    installed = true;
    writeFileSync(join(sidecar, 'request.txt'), token + '\n', { flag: 'wx' });
    const result = await game({ root, exe: 'AnomalyDX11.exe', timeout: '180', screenshot: false },
      (directory, context) => probeScenario(directory, sidecar, token, report, context), report);
    return { ...result, report };
  } catch (error) {
    throw new Error(error.message + '\nProbe report folder ' + report, { cause: error });
  } finally {
    if (installed) unlinkIfPresent(script);
    for (const name of sidecarFiles) unlinkIfPresent(join(sidecar, name));
    rmdirSync(sidecar);
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, root: { type: 'string' } } });
    if (!values.live || !values.root) {
      throw new Error('Usage: node harness/visual-only.mjs --live --root <disposable-game-root>');
    }
    console.log(JSON.stringify(await runVisualProbe(values.root), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
