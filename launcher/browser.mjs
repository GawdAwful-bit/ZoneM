import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  createHash,
  randomUUID,
  X509Certificate,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { identityId, validName } from '../src/identity.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { directory, listServers, validPort } from '../master/directory.mjs';
import officialDirectory from '../master/official.json' with { type: 'json' };

const read = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
function save(file, data) {
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

export function player(root, newName, profileDir) {
  if (newName !== undefined && !validName(newName))
    throw Error('Use 2–24 letters, numbers, underscores or hyphens.');
  const dir =
    profileDir ||
    process.env.ZONEM_PROFILE_DIR ||
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ZoneM') : join(root, 'Profile'));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyFile = join(dir, 'player.key');
  const nameFile = join(dir, 'player.json');
  if (!existsSync(keyFile)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    try {
      writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  const key = createPrivateKey(readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Invalid player key. Restore your profile backup.');
  const id = identityId(createPublicKey(key));
  const name = newName ?? (existsSync(nameFile) ? read(nameFile).name : 'Stalker_' + id.slice(-6));
  if (!validName(name)) throw Error('Invalid name. Edit the profile name.');
  if (newName !== undefined || !existsSync(nameFile)) save(nameFile, { id, name });
  return { id, name, key };
}

const endpointId = ({ host, port, caPem }) =>
  'net-' +
  createHash('sha256')
    .update(JSON.stringify([host, port, new X509Certificate(caPem).fingerprint256]))
    .digest('hex')
    .slice(0, 32);
const formatAddress = ({ host, port }) => (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port;
export function address(value) {
  const match = /^(?:\[([a-fA-F0-9:]+)\]|([A-Za-z0-9.-]{1,253}))(?::(\d{1,5}))?$/.exec(value?.trim());
  if (!match || (match[1] && isIP(match[1]) !== 6) || !validPort(Number(match[3] || 25370)))
    throw Error('Use a hostname or IP and TCP port, e.g. host.example:25370.');
  return { host: (match[1] || match[2]).toLowerCase(), port: Number(match[3] || 25370) };
}
async function inspect(address) {
  const { host, port } = address;
  // Retrieve a leaf certificate for explicit trust-on-first-use. Never send
  // player data or application requests over this unauthenticated socket.
  const socket = tls.connect({
    host,
    port,
    servername: isIP(host) ? undefined : host,
    rejectUnauthorized: false,
  });
  const timer = setTimeout(() => socket.destroy(Error('Connection timed out.')), 3500);
  try {
    await once(socket, 'secureConnect');
    const cert = socket.getPeerX509Certificate();
    if (!cert || !(isIP(host) ? cert.checkIP(host) : cert.checkHost(host)))
      throw Error('The certificate does not match this address.');
    return { host, port, caPem: cert.toString(), secure: true };
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

export function browser(root, query, profileDir) {
  const getPlayer = () => player(root, undefined, profileDir);
  const dir = join(root, 'Browser');
  mkdirSync(dir, { recursive: true });
  const saved = join(dir, 'catalog.json');
  const data = existsSync(saved) ? read(saved) : { entries: {}, favorites: [], history: [], internet: [] };
  const descriptor = join(root, 'ZoneM-directory.json');
  function commit() {
    const keep = new Set([
      ...data.favorites,
      ...data.history,
      ...data.internet,
      data.pending,
      data.lastDirect,
    ]);
    for (const k of Object.keys(data.entries)) if (!keep.has(k)) delete data.entries[k];
    save(saved, data);
  }
  function remember(entry) {
    const file = endpointId(entry);
    data.entries[file] = { host: entry.host, port: entry.port, caPem: entry.caPem, secure: true };
    return file;
  }
  function lookup(file) {
    if (!/^net-[a-f0-9]{32}$/.test(file) || !Object.hasOwn(data.entries, file))
      throw Error('Refresh the server list.');
    const entry = data.entries[file];
    if (endpointId(entry) !== file || entry.secure !== true) throw Error('Invalid saved endpoint.');
    return { host: entry.host, port: entry.port, secure: true, caPem: entry.caPem };
  }
  function config(file) {
    if (file === data.pending) throw Error('Confirm the certificate first.');
    const identity = getPlayer();
    return { ...lookup(file), identity, id: identity.id };
  }
  function record(file) {
    if (!/^[a-f0-9]{24}\.json$/.test(file)) lookup(file);
    data.history = [file, ...data.history.filter((f) => f !== file)].slice(0, 50);
    commit();
  }
  function favorite(file) {
    if (file === data.pending) throw Error('Confirm the certificate first.');
    if (!/^[a-f0-9]{24}\.json$/.test(file)) lookup(file);
    data.favorites = data.favorites.includes(file)
      ? data.favorites.filter((x) => x !== file)
      : [file, ...data.favorites];
    commit();
  }
  async function describe(file, person, { strict = false, listing } = {}) {
    const entry = lookup(file);
    const row = {
      file,
      address: formatAddress(entry),
      player: person.name,
      favorite: data.favorites.includes(file),
      fingerprint: new X509Certificate(entry.caPem).fingerprint256,
    };
    try {
      const status = await query(entry, PLAYTEST);
      if (!status.profiles)
        return { ...row, ...status, joinable: false, reason: 'This server requires a private invite.' };
      return { ...row, ...status };
    } catch (e) {
      if (strict) throw e;
      return {
        ...row,
        name: listing?.name ?? 'Offline',
        online: false,
        players: listing ? listing.online + ' / ' + listing.maxPlayers : '—',
        latency: '—',
        map: listing?.map ?? '—',
        description: listing?.description,
        region: listing?.region,
        tags: listing?.tags,
        mods: listing?.mods,
        password: listing?.password,
        joinable: false,
        reason: 'Unavailable or certificate changed.',
      };
    }
  }
  async function direct(input) {
    const entry = await inspect(address(input));
    const file = remember(entry);
    const info = await describe(file, getPlayer(), { strict: true });
    data.pending =
      data.favorites.includes(file) ||
      data.history.includes(file) ||
      data.internet.includes(file) ||
      data.lastDirect === file
        ? null
        : file;
    if (!data.pending) data.lastDirect = file;
    commit();
    return { ...info, trusted: !data.pending };
  }
  function trust(file) {
    if (data.pending !== file && data.lastDirect !== file)
      throw Error('Probe this server again before trusting it.');
    lookup(file);
    data.pending = null;
    data.lastDirect = file;
    commit();
  }
  function configure(value) {
    save(descriptor, directory(value));
  }
  async function list(tab, privateServers) {
    const { name, id } = getPlayer();
    const identity = { name, id };
    const privateRows = async () =>
      (await privateServers()).map((row) => ({ ...row, favorite: data.favorites.includes(row.file) }));
    if (tab === 'private') return { identity, message: '', servers: await privateRows() };
    let message = '';
    const listings = new Map();
    if (tab === 'internet') {
      try {
        const entries = await listServers(existsSync(descriptor) ? read(descriptor) : officialDirectory);
        for (const entry of entries) listings.set(remember(entry), entry);
        data.internet = [...listings.keys()];
        if (data.internet.includes(data.pending)) data.pending = null;
        commit();
        if (!entries.length) message = 'Directory online. No servers are advertising right now.';
      } catch {
        return {
          identity,
          servers: [],
          message: 'Directory unavailable. Favorites, history and private invites still work.',
        };
      }
    } else if (!['favorites', 'history'].includes(tab)) throw Error('Unknown server tab.');
    const keys = data[tab],
      servers = new Array(keys.length);
    const profiles = keys.some((k) => k.endsWith('.json')) ? await privateRows() : [];
    let index = 0;
    await Promise.all(
      Array.from({ length: Math.min(12, keys.length) }, async () => {
        while (index < keys.length) {
          const i = index++;
          servers[i] = keys[i].endsWith('.json')
            ? profiles.find((r) => r.file === keys[i])
            : await describe(keys[i], identity, { listing: listings.get(keys[i]) });
        }
      }),
    );
    return { identity, message, servers: servers.filter(Boolean) };
  }
  function forget(file) {
    data.favorites = data.favorites.filter((v) => v !== file);
    data.history = data.history.filter((v) => v !== file);
    commit();
  }
  return { list, direct, trust, config, record, favorite, configure, forget };
}
