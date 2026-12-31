import { readFileSync, mkdirSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYTEST } from '../src/world.mjs';
import { startServer } from '../src/server.mjs';
import officialDirectory from '../master/official.json' with { type: 'json' };

const defaultDescriptor = 'ZoneM-directory.json';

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
    public: 'false',
    allowProfiles: 'false',
    directory: defaultDescriptor,
    description: '',
    tags: '',
    region: '',
    passwordFile: '',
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
  for (const key of ['public', 'allowProfiles']) {
    if (!['true', 'false'].includes(config[key])) throw Error(key + ' must be true or false');
    config[key] = config[key] === 'true';
  }
  if (config.public) config.allowProfiles = true;
  if (config.allowProfiles && !config.tlsCert)
    throw Error('Use setup.bat to configure TLS before enabling public profiles.');
  if (config.passwordFile && !config.allowProfiles) throw Error('A server password requires profile login.');
  for (const [key, max] of [
    ['description', 160],
    ['tags', 80],
    ['region', 24],
  ])
    if (config[key].length > max || /[\x00-\x1F\x7f]/.test(config[key])) throw Error('Invalid ' + key);
  const path = (value) => resolve(directory, value);
  return {
    ...config,
    enabled,
    accounts: path(config.accounts),
    database: path(config.database),
    log: path(config.log),
    directory: path(config.directory || defaultDescriptor),
    passwordFile: config.passwordFile && path(config.passwordFile),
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
  const password = config.passwordFile ? readFileSync(config.passwordFile, 'utf8').trim() : '';
  if (config.passwordFile && (!password || password.length > 128 || /[\r\n]/.test(password)))
    throw Error('Use one password of 1 to 128 characters.');
  const metadata = {
    description: config.description,
    tags: config.tags,
    region: config.region,
    mods: config.enabled.join(', '),
  };
  let api, master;
  if (config.public) {
    api = await import('../master/directory.mjs');
    if (existsSync(config.directory)) {
      master = api.directory(JSON.parse(readFileSync(config.directory, 'utf8').replace(/^\uFEFF/, '')));
    } else if (config.directory === resolve(directory, defaultDescriptor)) {
      master = api.directory(officialDirectory);
    } else {
      throw Error('Missing ZoneM directory descriptor. Set directory in server.cfg.');
    }
  }
  mkdirSync(dirname(config.database), { recursive: true });
  mkdirSync(dirname(config.log), { recursive: true });
  const log = (message) => {
    const line = `${new Date().toISOString()} ${message}`;
    appendFileSync(config.log, line + '\n');
    console.log(line);
  };
  const server = await startServer({
    playtest: true,
    profiles: config.allowProfiles,
    metadata,
    password,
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
  let stopping = false,
    timer,
    heartbeat,
    listing,
    failed = null;
  if (master) {
    listing = {
      ...metadata,
      name: config.name,
      port: server.port,
      caPem: transport.cert.toString(),
      build: PLAYTEST,
      map: 'Cordon',
      maxPlayers: config.maxPlayers,
      password: !!password,
    };
    const update = () => {
      if (stopping || heartbeat) return;
      heartbeat = api
        .advertise(master, { ...listing, online: server.stats().online }, transport.key.toString())
        .then(() => {
          if (failed !== false) log('Directory listing active');
          failed = false;
        })
        .catch(() => {
          if (failed !== true)
            log(
              'Directory registration failed. Check endpoint, advertised address and certificate. Retrying.',
            );
          failed = true;
        })
        .finally(() => {
          heartbeat = undefined;
        });
    };
    update();
    timer = setInterval(update, 20000);
  }
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await server.close();
    if (master) {
      await heartbeat;
      try {
        await api.unlist(master, { ...listing, online: 0 }, transport.key.toString());
      } catch {
        log('Directory unavailable. Listing will expire.');
      }
    }
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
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
