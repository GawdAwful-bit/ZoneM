import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  renameSync,
  copyFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const home = dirname(fileURLToPath(import.meta.url));
const game = join(home, 'Game');
const invites = join(home, 'Servers');
const payload = join(home, 'payload');
const executable = join(game, 'bin', 'AnomalyDX11.exe');
const api = 'https://api.github.com/repos/GawdAwful-bit/ZoneM/releases/latest';
const scripts = ['client/gamedata/scripts/zonem.script', 'client/gamedata/scripts/zonem_render.script'];
export const payloadFiles = [
  'client/bridge.mjs',
  'client/session.mjs',
  'src/replication.mjs',
  'src/world.mjs',
  ...scripts,
];

export function profile(text) {
  if (text.length > 16384) throw Error('Invite is too large.');
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw Error('Invalid player invite JSON.');
  }
  const { host, port, id, token, secure = false } = data ?? {};
  if (
    typeof host !== 'string' ||
    !/^[a-zA-Z0-9.:-]{1,253}$/.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof secure !== 'boolean' ||
    typeof id !== 'string' ||
    !/^[\w-]{1,40}$/.test(id) ||
    typeof token !== 'string' ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    throw Error('Select a ZoneM player invite JSON file.');
  if (!secure && !['127.0.0.1', '::1'].includes(host)) throw Error('Remote servers must use TLS.');
  return { host, port, id, token, secure };
}

export async function query({ host, port, secure }) {
  const start = performance.now();
  const socket = secure
    ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
    : net.connect({ host, port });
  const timer = setTimeout(() => socket.destroy(Error('Server timeout')), 3000);
  try {
    await once(socket, secure ? 'secureConnect' : 'connect');
    socket.write('{"type":"status","v":1}\n');
    let line = '';
    for await (const chunk of socket) {
      line += chunk;
      if (line.length > 4096) break;
      if (!line.includes('\n')) continue;
      const msg = JSON.parse(line.split('\n')[0]);
      if (
        msg.type !== 'status' ||
        msg.v !== 1 ||
        typeof msg.name !== 'string' ||
        msg.name.length > 80 ||
        !Number.isInteger(msg.online) ||
        !Number.isInteger(msg.maxPlayers)
      )
        break;
      return {
        name: msg.name,
        players: msg.online + ' / ' + msg.maxPlayers,
        latency: Math.round(performance.now() - start) + ' ms',
        online: true,
      };
    }
    throw Error('Server protocol mismatch.');
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

function listInvites() {
  mkdirSync(invites, { recursive: true });
  return readdirSync(invites).filter((name) => /^[a-f0-9]{24}\.json$/.test(name));
}

function readInvite(name) {
  if (!listInvites().includes(name)) throw Error('Unknown invite');
  return profile(readFileSync(join(invites, name), 'utf8'));
}

async function browse() {
  return Promise.all(
    listInvites().map(async (file) => {
      const p = readInvite(file);
      const item = { file, address: p.host + ':' + p.port, player: p.id };
      try {
        return { ...item, ...(await query(p)) };
      } catch {
        return { ...item, name: 'Offline', players: '—', latency: '—', online: false };
      }
    }),
  );
}

export function newer(tag, local) {
  const parts = (s) => /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(s)?.slice(1).map(Number);
  const a = parts(tag),
    b = parts(local);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

async function available() {
  const res = await fetch(api, { signal: AbortSignal.timeout(7000) });
  if (res.status === 404) return null;
  if (!res.ok) throw Error('GitHub update check failed.');
  const release = await res.json();
  const version = readFileSync(join(payload, 'version.txt'), 'utf8').trim();
  if (!newer(release.tag_name, version) || release.prerelease || release.draft) return null;
  const asset = release.assets.find((a) => a.name === 'ZoneM-payload.json');
  if (
    !asset ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
    asset.size > 4000000 ||
    asset.browser_download_url !==
      'https://github.com/GawdAwful-bit/ZoneM/releases/download/' + release.tag_name + '/ZoneM-payload.json'
  )
    return null;
  return { asset, version: release.tag_name };
}

export function applyPayload(root, bundle, version) {
  if (bundle.version !== version || bundle.schema !== 1) throw Error('Incompatible update format.');
  const files = [];
  for (const name of payloadFiles) {
    const data = bundle.files?.[name];
    if (typeof data !== 'string' || !data.length) throw Error('Update missing ' + name);
    files.push([join(root, 'payload', name), data]);
    if (scripts.includes(name)) files.push([join(root, 'Game', name.slice(7)), data]);
  }
  files.push([join(root, 'payload', 'version.txt'), version]);
  const backup = join(root, 'Backups', randomUUID());
  mkdirSync(backup, { recursive: true });
  const changed = [];
  try {
    for (const [target, data] of files) {
      const previous = join(backup, String(changed.length));
      copyFileSync(target, previous);
      const temp = target + '.' + randomUUID();
      try {
        writeFileSync(temp, data, { flag: 'wx' });
        renameSync(temp, target);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
      changed.push([previous, target]);
    }
  } catch (error) {
    for (const [previous, target] of changed.reverse()) copyFileSync(previous, target);
    throw error;
  }
}

async function update() {
  const release = await available();
  if (!release) throw Error('No compatible update available.');
  const { asset, version } = release;
  const res = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error('Update download failed.');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (
    bytes.length !== asset.size ||
    'sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest
  )
    throw Error('Update integrity check failed.');
  applyPayload(home, JSON.parse(bytes), version);
  console.log('Installed ' + version);
}

async function play(file) {
  const config = readInvite(file);
  await query(config);
  const dir = join(game, 'appdata', 'zonem');
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, 'test.flag'))) throw Error('Game is in test mode.');
  for (const name of ['actor.txt', 'world.txt', 'world.txt.tmp']) {
    const old = join(dir, name);
    if (existsSync(old)) unlinkSync(old);
  }
  const { startBridge } = await import('./payload/client/bridge.mjs');
  const bridge = startBridge(dir, config, {
    onEvent(msg) {
      if (msg.type === 'welcome') console.log('Connected as ' + msg.id);
    },
    onError(error) {
      console.error('Disconnected: ' + error.message);
      process.exitCode = 1;
    },
  });
  try {
    const child = spawn(executable, ['-nointro', '-nosplash'], {
      cwd: game,
      windowsHide: true,
      stdio: 'ignore',
    });
    console.log('Load a save or start a new game to join.');
    const [code] = await once(child, 'exit');
    if (code !== 0) throw Error('Anomaly closed with exit code ' + code);
  } finally {
    bridge.stop();
  }
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'import') {
      const invite = profile(readFileSync(resolve(arg), 'utf8'));
      mkdirSync(invites, { recursive: true });
      const key = createHash('sha256')
        .update(JSON.stringify([invite.host, invite.port, invite.id]))
        .digest('hex')
        .slice(0, 24);
      writeFileSync(join(invites, key + '.json'), JSON.stringify(invite), { mode: 0o600 });
      console.log('Added ' + invite.host);
    } else if (cmd === 'list') console.log(JSON.stringify(await browse()));
    else if (cmd === 'check') console.log((await available())?.version ?? '');
    else if (cmd === 'update') await update();
    else if (cmd === 'play') await play(arg);
    else throw Error('Unknown launcher action');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
