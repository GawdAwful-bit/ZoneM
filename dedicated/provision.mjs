import { randomBytes } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createCertificate } from './certificate.mjs';
import { loadConfig } from './server.mjs';
import { provisionWorker } from './worker.mjs';

const script = fileURLToPath(import.meta.url);
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const tokenPattern = /^[a-f0-9]{64}$/;

class SetupError extends Error {}

function validateName(value) {
  const name = value.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f\u2028\u2029]/.test(name)) {
    throw new SetupError('Enter a server name of 1 to 80 characters.');
  }
  return name;
}

function validateHost(value) {
  const host = value.trim().toLowerCase();
  const ip = host.includes('%') ? 0 : isIP(host);
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (ip === 6 && new URL(`http://[${host}]`).hostname !== '[::]') return host;
  if (ip === 4 && !['0.0.0.0', '255.255.255.255'].includes(host)) return host;
  if (
    !ip &&
    host.length <= 253 &&
    !/^[0-9.]+$/.test(host) &&
    host.split('.').every((part) => label.test(part))
  ) {
    return host;
  }
  throw new SetupError('Enter a reachable IP address or DNS name without a URL, brackets or port.');
}

function validatePort(value) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new SetupError('Enter a TCP port from 1 to 65535.');
  }
  return Number(value);
}

function validatePlayers(value) {
  const ids = value
    .trim()
    .split(/[,\s]+/)
    .filter(Boolean);
  if (!ids.length || ids.some((id) => !idPattern.test(id))) {
    throw new SetupError(
      'Enter player IDs separated by commas or spaces, using 1 to 40 letters, digits, underscores or hyphens per ID.',
    );
  }
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
    throw new SetupError('Player IDs must be unique regardless of case.');
  }
  return ids;
}

function validateBind(value) {
  if (!['0.0.0.0', '127.0.0.1', '::'].includes(value)) {
    throw new SetupError('Use 0.0.0.0 for IPv4, :: for IPv4 and IPv6, or 127.0.0.1 for local testing.');
  }
  return value;
}

function validateGame(value, directory) {
  if (typeof value !== 'string' || !value.trim())
    throw new SetupError('Enter the installed ZoneM Game folder.');
  let source, serverRoot, layout;
  try {
    source = realpathSync(value);
    serverRoot = realpathSync(directory);
    for (const file of ['bin/AnomalyDX11.exe', 'db/mods/00_modded_exes_gamedata.db0', 'fsgame.ltx']) {
      if (!lstatSync(join(source, file), { throwIfNoEntry: false })?.isFile())
        throw new SetupError('Choose the installed ZoneM Game folder containing Anomaly DX11 and the Monolith game archive.');
    }
    layout = readFileSync(join(source, 'fsgame.ltx'), 'latin1');
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError('Could not read that Game folder. Choose the Game subfolder of an installed ZoneM launcher.');
  }
  const fromGame = relative(source, serverRoot);
  if (!fromGame || (!isAbsolute(fromGame) && fromGame !== '..' && !fromGame.startsWith('..' + sep)))
    throw new SetupError('Put the dedicated server folder outside the selected Game folder.');
  if (!/^\$app_data_root\$\s*=[^\r\n|]*\|[^\r\n|]*\|\s*\$fs_root\$\s*\|[ \t]*appdata\\[ \t]*(?:;[^\r\n]*)?\r?$/m.test(layout) ||
      !/^\$game_saves\$\s*=[^\r\n|]*\|[^\r\n|]*\|\s*\$app_data_root\$\s*\|[ \t]*savedgames\\/m.test(layout))
    throw new SetupError('The selected Game needs the launcher layout with local appdata and savedgames.');
  if (lstatSync(join(source, 'gamedata', 'configs', 'axr_options.ltx.zonem-backup'), { throwIfNoEntry: false }))
    throw new SetupError('Close the launcher game and let it restore its settings before copying Game.');
  return source;
}

function readExisting(directory) {
  const configPath = join(directory, 'server.cfg');
  const configFile = lstatSync(configPath, { throwIfNoEntry: false });
  if (configFile && !configFile.isFile()) throw new SetupError('server.cfg must be a regular file.');
  const original = configFile && readFileSync(configPath);
  const template = original ?? readFileSync(join(dirname(script), 'server.cfg.example'));
  let config;
  if (original) {
    try {
      config = loadConfig(directory);
    } catch {
      throw new SetupError('Fix the existing server.cfg before running setup.');
    }
    if (config.tlsCert || !['127.0.0.1', '::1'].includes(config.host)) {
      throw new SetupError(
        'This folder already has a TLS or remote setup. Use a fresh extraction to provision a separate server.',
      );
    }
  }
  const accountsPath = config?.accounts ?? join(directory, 'accounts.json');
  const accountsFile = lstatSync(accountsPath, { throwIfNoEntry: false });
  let entries = [];
  if (accountsFile) {
    try {
      if (!accountsFile.isFile()) throw Error();
      const data = JSON.parse(readFileSync(accountsPath, 'utf8').replace(/^\uFEFF/, ''));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
      entries = Object.entries(data);
      if (
        entries.some(
          ([id, token]) => !idPattern.test(id) || typeof token !== 'string' || !tokenPattern.test(token),
        )
      ) {
        throw Error();
      }
    } catch {
      throw new SetupError('The existing accounts file is invalid. Restore it before running setup.');
    }
  }
  return { configPath, original, template, config, entries };
}

function updateConfig(template, settings) {
  const remaining = new Map(Object.entries(settings));
  const lines = template
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => {
      const key = /^\s*([A-Za-z]+)\s*=/.exec(line)?.[1];
      if (!remaining.has(key)) return line;
      const value = remaining.get(key);
      remaining.delete(key);
      return `${key}=${value}`;
    });
  for (const [key, value] of remaining) lines.push(`${key}=${value}`);
  return lines.join('\n') + '\n';
}

function writePrivate(path, data) {
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
}

function createConfig(path, data) {
  const file = openSync(path, 'wx', 0o600);
  try {
    try {
      writeFileSync(file, data);
    } finally {
      closeSync(file);
    }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

const json = (value) => JSON.stringify(value, null, 2) + '\n';

export function provision(directory, options) {
  directory = resolve(directory);
  const name = validateName(options.name);
  const host = validateHost(options.host);
  const port = validatePort(options.port ?? '25370');
  const ids = validatePlayers(options.players);
  const bind = validateBind(options.bind ?? '0.0.0.0');
  if (isIP(host) === 6 && bind === '0.0.0.0') {
    throw new SetupError('Set the bind address to :: to accept connections on the advertised IPv6 address.');
  }
  const game = options.game === undefined ? undefined : validateGame(options.game, directory);
  if (options.npcCombat && !game) throw new SetupError('--npc-combat requires --game.');
  const lock = join(directory, '.playtest-setup.lock');
  try {
    closeSync(openSync(lock, 'wx', 0o600));
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new SetupError(
        'A setup lock exists. If setup was interrupted, remove .playtest-setup.lock and retry.',
      );
    throw error;
  }
  let output;
  try {
    const { configPath, original, template, entries } = readExisting(directory);
    const accounts = new Map(entries);
    for (const id of ids) {
      if (!accounts.has(id)) accounts.set(id, randomBytes(32).toString('hex'));
    }
    if (new Set([...accounts.keys()].map((id) => id.toLowerCase())).size !== accounts.size) {
      throw new SetupError('An existing player ID conflicts with another ID that differs only by case.');
    }
    const { cert, key } = createCertificate(host);
    output = mkdtempSync(join(directory, 'playtest-'));
    const outputName = basename(output);
    const workerSettings = {};
    if (game) {
      try {
        provisionWorker(game, join(output, 'cordon'));
      } catch {
        throw new SetupError('Could not copy the private Cordon worker. Check free space and use a closed, complete Game folder with regular files and folders.');
      }
      workerSettings.simulationGame = `${outputName}/cordon`;
      workerSettings.persistSimulation = 'true';
      workerSettings.npcCombat = options.npcCombat === true ? 'true' : 'false';
    }
    const invites = join(output, 'invites');
    const local = join(invites, 'local');
    mkdirSync(local, { recursive: true, mode: 0o700 });
    writePrivate(join(output, 'accounts.json'), json(Object.fromEntries(accounts)));
    writePrivate(join(output, 'server-cert.pem'), cert);
    writePrivate(join(output, 'server-key.pem'), key);
    for (const [id, token] of accounts) {
      const invite = { host, port, id, token, secure: true, caPem: cert };
      const file = `player-${id}.json`;
      writePrivate(join(invites, file), json(invite));
      writePrivate(join(local, file), json({ ...invite, host: '127.0.0.1' }));
    }
    const updatedConfig = updateConfig(template, {
      name,
      host: bind,
      port,
      accounts: `${outputName}/accounts.json`,
      tlsCert: `${outputName}/server-cert.pem`,
      tlsKey: `${outputName}/server-key.pem`,
      ...workerSettings,
    });
    if (original) {
      const nextConfig = join(output, 'server.cfg.new');
      writePrivate(nextConfig, updatedConfig);
      writePrivate(join(output, 'server.cfg.previous'), original);
      if (!readFileSync(configPath).equals(original)) {
        throw new SetupError('server.cfg changed during setup. Run setup again.');
      }
      renameSync(nextConfig, configPath);
    } else {
      createConfig(configPath, updatedConfig);
    }
    return { invites, local };
  } catch (error) {
    if (output && dirname(output) === directory) rmSync(output, { recursive: true, force: true });
    throw error;
  } finally {
    unlinkSync(lock);
  }
}

async function prompt(directory) {
  const { config, entries } = readExisting(directory);
  const terminal = createInterface({ input: stdin, crlfDelay: Infinity });
  const lines = terminal[Symbol.asyncIterator]();
  async function ask(label, fallback, validate, optional = false) {
    for (;;) {
      stdout.write(`${label}${fallback ? ` [${fallback}]` : ''}: `);
      const answer = await lines.next();
      if (answer.done) {
        if (optional) return fallback;
        throw new SetupError('Setup canceled before all answers were entered.');
      }
      const value = answer.value.trim() || fallback;
      try {
        validate(value);
        return value;
      } catch (error) {
        if (!(error instanceof SetupError)) throw error;
        console.log(error.message);
      }
    }
  }
  try {
    console.log('Stop the dedicated server before setup. Press Ctrl+C to cancel.');
    const name = await ask('Server name', config?.name ?? 'ZoneM server', validateName);
    const host = await ask('IP or DNS name players will connect to', '', validateHost);
    const players = await ask(
      'Player IDs (comma or space separated)',
      entries.length ? entries.map(([id]) => id).join(',') : 'stalker',
      validatePlayers,
    );
    const port = await ask('TCP port', String(config?.port ?? 25370), validatePort);
    const game = await ask(
      'Installed ZoneM Game folder (Enter for ' + (config?.simulationGame ? 'existing worker' : 'network-only') + ')',
      '',
      value => {
        if (value) validateGame(value.replace(/^"(.*)"$/, '$1'), directory);
      },
      true,
    );
    const combat = game && await ask('Enable experimental shared NPC combat', 'no', value => {
      if (!/^(yes|no)$/i.test(value)) throw new SetupError('Enter yes or no.');
    });
    const bind = isIP(validateHost(host)) === 6 ? '::' : '0.0.0.0';
    return { name, host, players, port, bind, ...(game && {
      game: game.replace(/^"(.*)"$/, '$1'),
      npcCombat: /^yes$/i.test(combat),
    }) };
  } finally {
    terminal.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  let directory = dirname(script);
  let options;
  if (args.length) {
    try {
      const { values } = parseArgs({
        args,
        options: {
          directory: { type: 'string' },
          name: { type: 'string' },
          host: { type: 'string' },
          players: { type: 'string' },
          port: { type: 'string' },
          bind: { type: 'string' },
          game: { type: 'string' },
          'npc-combat': { type: 'boolean' },
        },
      });
      if (!values.name || !values.host || !values.players) throw Error();
      directory = resolve(values.directory ?? directory);
      options = { ...values, npcCombat: values['npc-combat'] };
    } catch {
      throw new SetupError(
        'Usage: node.exe provision.mjs --name NAME --host IP_OR_DNS --players ID[,ID] [--port PORT] [--bind IP] [--directory PATH] [--game PATH [--npc-combat]]',
      );
    }
  } else {
    options = await prompt(directory);
  }
  const { invites, local } = provision(directory, options);
  const { simulationGame, npcCombat } = loadConfig(directory);
  if (simulationGame) {
    console.log(npcCombat ? 'Mode: shared native simulation with experimental NPC combat.' : 'Mode: shared native simulation.');
  } else {
    console.log('Mode: network-only. No shared native AI worker is configured.');
  }
  console.log(
    `Ready. Run start.bat in the server folder.\nPlayer invites: ${invites}\nHost-only invites: ${local}`,
  );
  console.log('Give each player only their own invite. Keep the accounts and private key on the server.');
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  main().catch((error) => {
    console.error(
      error instanceof SetupError
        ? error.message
        : 'Setup could not write the server files. Check that the folder is writable and retry.',
    );
    process.exitCode = 1;
  });
}
