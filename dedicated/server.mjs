import { readFileSync, mkdirSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';

export function loadConfig(directory) {
  const defaults = {
    name: 'ZoneM server',
    host: '127.0.0.1',
    port: '25370',
    maxPlayers: '256',
    enabledModules: '',
    accounts: 'accounts.json',
    database: 'data/world.sqlite',
    log: 'logs/server.log',
    tlsCert: '',
    tlsKey: '',
  };
  const config = { ...defaults };
  const seen = new Set();
  const text = readFileSync(resolve(directory, 'server.cfg'), 'utf8').replace(/^\uFEFF/, '');
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !Object.hasOwn(defaults, match[1]) || seen.has(match[1]))
      throw Error(`Invalid or duplicate setting on line ${index + 1}`);
    seen.add(match[1]);
    config[match[1]] = match[2];
  }
  for (const key of ['name', 'host', 'accounts', 'database', 'log'])
    if (!config[key]) throw Error(`${key} cannot be empty`);
  for (const [key, min, max] of [
    ['port', 1, 65535],
    ['maxPlayers', 1, 10000],
  ]) {
    if (!/^\d+$/.test(config[key]) || Number(config[key]) < min || Number(config[key]) > max)
      throw Error(`${key} must be between ${min} and ${max}`);
    config[key] = Number(config[key]);
  }
  const enabled = config.enabledModules ? config.enabledModules.split(',').map((s) => s.trim()) : [];
  if (
    enabled.some((s) => !['housing', 'businesses', 'missions'].includes(s)) ||
    new Set(enabled).size !== enabled.length
  )
    throw Error('enabledModules must contain distinct supported module names');
  if (!!config.tlsCert !== !!config.tlsKey) throw Error('Set both tlsCert and tlsKey, or leave both empty');
  if (!config.tlsCert && !['127.0.0.1', '::1'].includes(config.host))
    throw Error('A non-loopback host requires tlsCert and tlsKey');
  const path = (value) => resolve(directory, value);
  return {
    ...config,
    enabled,
    accounts: path(config.accounts),
    database: path(config.database),
    log: path(config.log),
    tlsCert: config.tlsCert && path(config.tlsCert),
    tlsKey: config.tlsKey && path(config.tlsKey),
  };
}

export async function run(directory) {
  const config = loadConfig(directory);
  if (!existsSync(config.accounts)) {
    if (!['127.0.0.1', '::1'].includes(config.host))
      throw Error('Create accounts.json before starting a non-loopback server');
    const invite = resolve(directory, 'invites/player-stalker.json');
    if (existsSync(invite))
      throw Error(
        'Account file is missing but the starter invite already exists; restore the account file or move the invite',
      );
    const token = randomBytes(32).toString('hex');
    mkdirSync(dirname(config.accounts), { recursive: true });
    mkdirSync(dirname(invite), { recursive: true });
    writeFileSync(config.accounts, JSON.stringify({ stalker: token }, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    writeFileSync(
      invite,
      JSON.stringify(
        { host: config.host, port: config.port, secure: !!config.tlsCert, id: 'stalker', token },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log('Created private starter account and invites/player-stalker.json');
  }
  const accounts = JSON.parse(readFileSync(config.accounts, 'utf8'));
  const transport = config.tlsCert
    ? { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) }
    : undefined;
  mkdirSync(dirname(config.database), { recursive: true });
  mkdirSync(dirname(config.log), { recursive: true });
  const log = (message) => {
    const line = `${new Date().toISOString()} ${message}`;
    appendFileSync(config.log, line + '\n');
    console.log(line);
  };
  const server = await startServer({
    playtest: true,
    name: config.name,
    host: config.host,
    port: config.port,
    maxPlayers: config.maxPlayers,
    enabled: config.enabled,
    dbPath: config.database,
    accounts,
    transport,
  });
  log(`${config.name} listening on ${config.host}:${server.port}`);
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await server.close();
    log('Server stopped');
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return { server, stop };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(dirname(fileURLToPath(import.meta.url))).catch((error) => {
    console.error(`Cannot start server: ${error.message}. Check server.cfg and the referenced files.`);
    process.exitCode = 1;
  });
}
