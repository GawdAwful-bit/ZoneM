import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  renameSync,
  realpathSync,
} from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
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
const scripts = ['client/gamedata/scripts/zonem.script', 'client/gamedata/scripts/zonem_render.script', 'client/gamedata/scripts/zonem_loot.script'];
const maxNativeSaveBytes = 512 * 1024 * 1024;
const maxResumeMetadataBytes = 4096;
const levelNames = {l01_escape:'Cordon',l02_garbage:'Garbage',l03_agroprom:'Agroprom',k01_darkscape:'Darkscape'};
const resumeLevels = new Set(['l01_escape','l02_garbage','l03_agroprom','k01_darkscape']);
const nativeLoadPlans = new WeakMap();
const readOnly = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
export const payloadFiles = [
  'client/bridge.mjs',
  'client/checkpoint.mjs',
  'src/identity.mjs',
  'master/directory.mjs',
  'master/official.json',
  'launcher/browser.mjs',
  'launcher/updater.mjs',
  'launcher/content.mjs',
  'launcher/packs.mjs',
  'launcher/profiles.mjs',
  'launcher/swap.mjs',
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
  const { host, port, id, token, secure = false, caPem } = data ?? {};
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
  if (caPem !== undefined) {
    if (
      !secure ||
      typeof caPem !== 'string' ||
      !/^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(caPem)
    )
      throw Error('Invalid invite certificate');
    const cert = new X509Certificate(caPem);
    if (!(net.isIP(host) ? cert.checkIP(host) : cert.checkHost(host)))
      throw Error('Invite address does not match its certificate');
  }
  return { host, port, id, token, secure, ...(caPem ? { caPem } : {}) };
}

const loadBrowser = () =>
  existsSync(join(payload, 'launcher/browser.mjs'))
    ? import('./payload/launcher/browser.mjs')
    : import('./browser.mjs');
const loadIdentity = () =>
  existsSync(join(payload, 'src/identity.mjs'))
    ? import('./payload/src/identity.mjs')
    : import('../src/identity.mjs');
const loadPacks = () =>
  existsSync(join(payload, 'launcher/packs.mjs'))
    ? import('./payload/launcher/packs.mjs')
    : import('./packs.mjs');

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const hex = (value, length) => typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value);
const uuid = (value) => typeof value === 'string' && value.length === 36
  && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function parseResume(value) {
  if (!exactKeys(value, ['worldId', 'characterId', 'level']) || !hex(value.worldId, 32)
    || !uuid(value.characterId) || !resumeLevels.has(value.level)) return null;
  return Object.freeze({ worldId: value.worldId, characterId: value.characterId, level: value.level });
}

/** Bind local data to the pinned TLS endpoint and to the credential used to authenticate. */
export function resumeScope(config, peerFingerprint) {
  if (config.secure !== true || !config.caPem || typeof peerFingerprint !== 'string'
    || typeof config.host !== 'string' || !config.host || !Number.isInteger(config.port)
    || config.port < 1 || config.port > 65535) return null;
  let pin;
  try {
    pin = sha256(new X509Certificate(config.caPem).raw);
  } catch {
    return null;
  }
  if (pin !== peerFingerprint.replaceAll(':', '').toLowerCase()) return null;
  let credential;
  if (config.identity) {
    const id = config.identity.id;
    if (typeof id !== 'string' || id.length !== 35 || !/^zm_[a-f0-9]{32}$/.test(id)) return null;
    credential = ['identity', id];
  } else if (typeof config.id === 'string' && /^[\w-]{1,40}$/.test(config.id) && hex(config.token, 64)) {
    credential = ['invite', config.id, sha256(config.token)];
  } else return null;
  return sha256(JSON.stringify(['zonem-native-resume-v1', config.host.toLowerCase(), config.port, pin, credential]));
}

export async function query(
  config,
  build,
  verify = false,
  { includeResume = false } = {},
) {
  const { host, port, secure, caPem, id, token, identity, password } = config;
  const auth = verify && identity ? await loadIdentity() : null;
  const start = performance.now();
  const socket = secure
    ? tls.connect({ host, port, ca: caPem, servername: net.isIP(host) ? undefined : host })
    : net.connect({ host, port });
  const timer = setTimeout(() => socket.destroy(Error('Server timeout')), 3000);
  try {
    await once(socket, secure ? 'secureConnect' : 'connect');
    const peer = verify && includeResume && secure ? socket.getPeerCertificate()?.fingerprint256 : undefined;
    socket.setEncoding('utf8');
    const frame = verify ? { type: 'check', v: 1, id, token, build } : { type: 'status', v: 1 };
    socket.write(JSON.stringify(auth ? auth.authenticate(socket, frame, identity, password) : frame) + '\n');
    // The authenticated reply can carry an 8 KiB pack manifest. Public status stays small.
    const limit = verify ? 12288 : 4096;
    let line = '';
    for await (const chunk of socket) {
      line += chunk;
      const end = line.indexOf('\n');
      if (end !== -1) line = line.slice(0, end);
      if (Buffer.byteLength(line) > limit) break;
      if (end === -1) continue;
      const msg = JSON.parse(line);
      if (verify) {
        if (msg.type === 'ready' && msg.v === 1 && msg.build === build) {
          if (
            build &&
            (msg.manifest?.version !== 1 ||
              msg.manifest?.engine !== 'MT-2026.12.26' ||
              msg.manifest?.game !== '1.5.3' ||
              msg.manifest?.api !== 1 ||
              !Array.isArray(msg.manifest?.modules))
          )
            throw Error('Server content manifest does not match this build.');
          const packManifest = Object.hasOwn(msg, 'packs') ? (await loadPacks()).sessionPackManifest(msg) : undefined;
          if (!includeResume) return packManifest;
          const resume = parseResume(msg.resume);
          const scope = !Object.hasOwn(msg, 'resume') || resume ? resumeScope(config, peer) : null;
          return { packManifest, resume, scope };
        }
        throw Error(
          {
            AUTH: 'Invite rejected. Ask the host for a new player invite.',
            BANNED: 'This account is blocked by the host.',
            ALREADY_ONLINE: 'This player is already connected. Use a different invite or wait 20 seconds.',
            FULL: 'Server full.',
            PASSWORD: 'The server password is incorrect.',
          }[msg.code] ?? 'Client and server are incompatible.',
        );
      }
      if (
        msg.type !== 'status' ||
        msg.v !== 1 ||
        typeof msg.name !== 'string' ||
        msg.name.length > 80 ||
        !Number.isInteger(msg.online) ||
        !Number.isInteger(msg.maxPlayers)
      )
        break;
      const reason =
        msg.build !== build
          ? 'Install the same ZoneM playtest version as the server.'
          : msg.online >= msg.maxPlayers
            ? 'Server full.'
            : '';
      return {
        ...(build ? { map: msg.map === 'Cordon' ? 'Cordon' : 'Unknown', reason, joinable: !reason } : {}),
        ...(msg.profiles === true
          ? {
              profiles: true,
              password: msg.password === true,
              description: typeof msg.description === 'string' ? msg.description.slice(0, 160) : '',
              region: typeof msg.region === 'string' ? msg.region.slice(0, 24) : '',
              tags: typeof msg.tags === 'string' ? msg.tags.slice(0, 80) : '',
              mods: typeof msg.mods === 'string' ? msg.mods.slice(0, 120) : '',
            }
          : {}),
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
  const { PLAYTEST } = await import('./payload/src/world.mjs');
  return Promise.all(
    listInvites().map(async (file) => {
      let p;
      try {
        p = readInvite(file);
      } catch {
        return {
          file,
          name: 'Invalid invite',
          address: '',
          player: '',
          players: '—',
          latency: '—',
          map: '—',
          online: false,
          joinable: false,
          reason: 'Remove and import a valid invite.',
        };
      }
      const item = { file, address: p.host + ':' + p.port, player: p.id };
      try {
        return { ...item, ...(await query(p, PLAYTEST)), password: false };
      } catch {
        return {
          ...item,
          name: 'Offline',
          players: '—',
          latency: '—',
          online: false,
          joinable: false,
          map: '—',
          reason: 'Check the address, certificate and TCP port with the host.',
        };
      }
    }),
  );
}

const updater = () =>
  existsSync(join(payload, 'launcher/updater.mjs'))
    ? import('./payload/launcher/updater.mjs')
    : import('./updater.mjs');

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const resumeBase = ({ worldId, characterId }) => 'zonem_player_' + worldId + '_' + characterId.replaceAll('-', '');
const sameCharacter = (a, b) => a.worldId === b.worldId && a.characterId === b.characterId;
const validSlot = (value) => value === 0 || value === 1;
const diskInfo = (path) => lstat(path, { bigint: true });
const diskInfoSync = (path) => lstatSync(path, { bigint: true });
const sameFile = (a, b) => a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.size === b.size
  && a.nlink === b.nlink && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

function resumeDirectory(gameRoot) {
  let path = resolve(gameRoot);
  if (!diskInfoSync(path).isDirectory()) throw Error('Invalid native save root.');
  path = realpathSync.native(path);
  for (const segment of ['appdata', 'zonem_saves']) {
    path = join(path, segment);
    if (!diskInfoSync(path).isDirectory() || !samePath(realpathSync.native(path), path))
      throw Error('Native save directories cannot be redirected.');
  }
  return path;
}

function requireResumeFile(info, maxBytes, expected) {
  if (!info.isFile() || info.nlink !== 1n || info.size < 1n || info.size > BigInt(maxBytes)
    || (expected && info.size !== BigInt(expected.bytes))) throw Error('Invalid native save file.');
}

function readResumeMetadata(path) {
  const info = diskInfoSync(path);
  requireResumeFile(info, maxResumeMetadataBytes);
  const file = openSync(path, readOnly);
  try {
    if (!sameFile(info, fstatSync(file, { bigint: true }))) throw Error('Native metadata changed before reading.');
    const buffer = Buffer.allocUnsafe(Number(info.size));
    let offset = 0;
    while (offset < buffer.length) {
      const bytes = readSync(file, buffer, offset, buffer.length - offset, offset);
      if (!bytes) throw Error('Native metadata was truncated.');
      offset += bytes;
    }
    if (!sameFile(info, fstatSync(file, { bigint: true })) || !sameFile(info, diskInfoSync(path)))
      throw Error('Native metadata changed while reading.');
    return JSON.parse(buffer.toString('utf8'));
  } finally {
    closeSync(file);
  }
}

async function verifyResumeFile(path, expected) {
  const info = await diskInfo(path);
  requireResumeFile(info, maxNativeSaveBytes, expected);
  const file = await open(path, readOnly);
  try {
    if (!sameFile(info, await file.stat({ bigint: true }))) throw Error('Native save changed before reading.');
    const size = Number(info.size);
    const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
    const hash = createHash('sha256');
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (!bytesRead) throw Error('Native save was truncated.');
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (!sameFile(info, await file.stat({ bigint: true })) || !sameFile(info, await diskInfo(path)))
      throw Error('Native save changed while reading.');
    if (hash.digest('hex') !== expected.sha256) throw Error('Native save checksum mismatch.');
    return info;
  } finally {
    await file.close();
  }
}

function existsOnDisk(path) {
  try {
    diskInfoSync(path);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

function readResumePointer(directory, base, scope) {
  const path = join(directory, base + '.json');
  if (!existsOnDisk(path)) return null;
  const pointer = readResumeMetadata(path);
  if (!exactKeys(pointer, ['schema', 'scope', 'slot']) || pointer.schema !== 1
    || pointer.scope !== scope || !validSlot(pointer.slot)) throw Error('Native save pointer does not match this profile.');
  return pointer;
}

function saveDigest(value) {
  return exactKeys(value, ['bytes', 'sha256']) && Number.isSafeInteger(value.bytes)
    && value.bytes >= 1 && value.bytes <= maxNativeSaveBytes && hex(value.sha256, 64);
}

const sameDigest = (a, b) => a === null || b === null ? a === b : a.bytes === b.bytes && a.sha256 === b.sha256;

function readResumeSlot(directory, base, scope, character, slot, level) {
  const name = base + '_' + slot;
  const record = readResumeMetadata(join(directory, name + '.json'));
  if (!exactKeys(record, ['schema', 'scope', 'worldId', 'characterId', 'level', 'slot', 'save', 'script'])
    || record.schema !== 1 || record.scope !== scope || !sameCharacter(record, character)
    || !resumeLevels.has(record.level) || (level && record.level !== level) || record.slot !== slot
    || !saveDigest(record.save) || (record.script !== null && !saveDigest(record.script)))
    throw Error('Native save companion does not match the session.');
  requireResumeFile(diskInfoSync(join(directory, name + '.scop')), maxNativeSaveBytes, record.save);
  const script = join(directory, name + '.scoc');
  if (record.script !== null) requireResumeFile(diskInfoSync(script), maxNativeSaveBytes, record.script);
  else if (existsOnDisk(script)) throw Error('Unverified script state beside the native save.');
  return record;
}

/** A missing or invalid checkpoint has no load plan. No alternate slot is guessed. */
export async function selectNativeResume(gameRoot, scope, value) {
  const resume = parseResume(value);
  if (!resume || !hex(scope, 64)) return null;
  try {
    const directory = resumeDirectory(gameRoot);
    const base = resumeBase(resume);
    const pointer = readResumePointer(directory, base, scope);
    if (!pointer) return null;
    const record = readResumeSlot(directory, base, scope, resume, pointer.slot, resume.level);
    const name = base + '_' + pointer.slot;
    const save = join(directory, name + '.scop');
    const saveInfo = await verifyResumeFile(save, record.save);
    const script = join(directory, name + '.scoc');
    const scriptInfo = record.script === null ? null : await verifyResumeFile(script, record.script);
    if (resumeDirectory(gameRoot) !== directory) return null;
    const saved = Object.freeze({ ...resume, name, slot: pointer.slot, scope });
    if (!currentNativeLoad(directory, base, saved, record, saveInfo, scriptInfo)) return null;
    nativeLoadPlans.set(saved, { root: resolve(gameRoot), directory, base, record, saveInfo, scriptInfo });
    return saved;
  } catch {
    return null;
  }
}

function currentNativeLoad(directory, base, saved, record, saveInfo, scriptInfo) {
  const pointer = readResumePointer(directory, base, saved.scope);
  if (pointer?.slot !== saved.slot) return false;
  const current = readResumeSlot(directory, base, saved.scope, saved, saved.slot, saved.level);
  return sameDigest(record.save, current.save) && sameDigest(record.script, current.script)
    && sameFile(saveInfo, diskInfoSync(join(directory, saved.name + '.scop')))
    && (scriptInfo === null || sameFile(scriptInfo, diskInfoSync(join(directory, saved.name + '.scoc'))));
}

function occupiedSlot(directory, name) {
  for (const extension of ['.scop', '.scoc', '.json', '.dds']) {
    if (existsOnDisk(join(directory, name + extension))) return true;
  }
  return false;
}

/** A local-only bridge option. Slot planning does not write or reserve any file. */
export function createResumeMarker(gameRoot, scope, expected, loaded, { playerId } = {}) {
  if (!hex(scope, 64)) return undefined;
  expected = parseResume(expected);
  let character = expected;
  let initialWelcome = true;
  let plannedFresh = false;
  function acceptWelcome(welcome) {
    const resume = parseResume(welcome?.resume);
    if (!resume || (playerId && welcome.id !== playerId)
      || !sameCharacter(welcome, resume) || welcome.spawn?.level !== resume.level
      || (character && !sameCharacter(character, resume))
      || (initialWelcome && loaded && loaded.level !== resume.level)) return null;
    initialWelcome = false;
    character ??= resume;
    return resume;
  }

  function checkpoint(welcome, level = welcome?.resume?.level) {
    const resume = acceptWelcome(welcome);
    if (!resume || !resumeLevels.has(level)) return null;
    try {
      const directory = resumeDirectory(gameRoot);
      const base = resumeBase(resume);
      const pointer = readResumePointer(directory, base, scope);
      let slot = 0;
      if (pointer) {
        if (!loaded && !plannedFresh) return null;
        readResumeSlot(directory, base, scope, resume, pointer.slot);
        slot = 1 - pointer.slot;
        if (occupiedSlot(directory, base + '_' + slot)) readResumeSlot(directory, base, scope, resume, slot);
      } else {
        if (loaded || occupiedSlot(directory, base + '_0') || occupiedSlot(directory, base + '_1')) return null;
        plannedFresh = true;
      }
      if (resumeDirectory(gameRoot) !== directory) return null;
      return Object.freeze({ name: base + '_' + slot, slot, scope, worldId: resume.worldId, characterId: resume.characterId, level });
    } catch {
      return null;
    }
  }
  return Object.freeze({ scope, expected, loaded, acceptWelcome, checkpoint });
}

export function prepareGame(root, load = null) {
  if (load) {
    const plan = nativeLoadPlans.get(load);
    if (plan?.root !== resolve(root)) throw Error('Native save was not verified for this game.');
    if (resumeDirectory(root) !== plan.directory
      || !currentNativeLoad(plan.directory, plan.base, load, plan.record, plan.saveInfo, plan.scriptInfo))
      throw Error('Native checkpoint changed before launch. Refresh and try again.');
  }
  const app = join(root, 'appdata');
  mkdirSync(join(app, 'zonem_saves'), { recursive: true });
  mkdirSync(join(app, 'screenshots'), { recursive: true });
  const layout = readFileSync(join(root, 'fsgame.ltx'), 'latin1');
  const redirected = layout.replace(
    /^(\$game_saves\$[^\r\n]*?\|\s*)savedgames\\/m,
    (_, prefix) => prefix + 'zonem_saves\\',
  );
  if (redirected === layout) throw Error('Unsupported Anomaly save layout. Check the installation.');
  writeFileSync(join(root, 'zonem-fs.ltx'), redirected, 'latin1');
  const video = join(app, 'zonem-user.ltx');
  if (!existsSync(video))
    writeFileSync(
      video,
      'rs_screenmode windowed\nvid_mode 1280x720\ng_always_active on\nkeypress_on_start off\n',
      { flag: 'wx' },
    );
  const settings = join(root, 'gamedata', 'configs', 'axr_options.ltx');
  mkdirSync(dirname(settings), { recursive: true });
  const backup = settings + '.zonem-backup';
  if (existsSync(backup))
    throw Error(
      'A previous session left axr_options.ltx.zonem-backup in gamedata/configs. Restore it before joining.',
    );
  if (existsSync(settings)) renameSync(settings, backup);
  const restore = () => {
    if (existsSync(settings)) unlinkSync(settings);
    if (existsSync(backup)) renameSync(backup, settings);
  };
  try {
    writeFileSync(
      settings,
      [
        '[temp]',
        'rspec_default = true',
        '[character_creation]',
        'new_game_difficulty = 1',
        'new_game_economy = 1',
        'new_game_faction = stalker',
        'new_game_map = rookie_village',
        'new_game_loadout = device_pda_1,wpn_pm',
        '',
      ].join('\r\n'),
      { flag: 'wx' },
    );
  } catch (e) {
    if (existsSync(backup)) renameSync(backup, settings);
    throw e;
  }
  return {
    restore,
    args: [
      '-nointro',
      '-nosplash',
      '-noprefetch',
      '-fsltx',
      'zonem-fs.ltx',
      '-ltx',
      'zonem-user.ltx',
      '-start',
      load ? 'server(' + load.name + '/single/alife/load)' : 'server(all/single/alife/new)',
      'client(localhost)',
    ],
  };
}

export async function play(
  file,
  { onStart, onEvent, signal, password, getPassword, profileDir, catalogRoot } = {},
) {
  const { PLAYTEST } = await import('./payload/src/world.mjs');
  const { startBridge } = await import('./payload/client/bridge.mjs');
  const personal = (await loadBrowser()).browser(catalogRoot ?? home, query, profileDir);
  const catalog = file.startsWith('net-') ? personal : null;
  const config = {
    ...(catalog ? catalog.config(file) : readInvite(file)),
    build: PLAYTEST,
    run: randomUUID(),
  };
  const status = await query(config, PLAYTEST);
  if (!status.joinable) throw Error(status.reason);
  if (catalog && !status.profiles) throw Error('This server requires a private invite.');
  if (catalog && status.password) {
    config.password = password ?? (await getPassword?.());
    if (!config.password) throw Error('A server password is required.');
  }
  console.log('Verifying Monolith and game files. The first check can take several minutes…');
  const { verifyContent } = await import('./payload/launcher/content.mjs');
  await verifyContent(home);
  const checked = await query(config, PLAYTEST, true, { includeResume: true });
  const { packManifest } = checked;
  const packTools = packManifest === undefined ? null : await loadPacks();
  for (const script of scripts) {
    // Pre-0.6 updaters replace only scripts already present in Game.
    const destination=join(game,script.slice(7));
    if(script.endsWith('/zonem_loot.script') && !existsSync(destination)) {
      const directory=join(game,'gamedata/scripts');
      if(realpathSync(directory)!==join(realpathSync(game),'gamedata/scripts')) throw Error('Unexpected scripts directory.');
      writeFileSync(destination,readFileSync(join(payload,script)),{flag:'wx'});
    }
    if (!readFileSync(join(payload, script)).equals(readFileSync(join(game, script.slice(7)))))
      throw Error('Installed ZoneM scripts do not match this build. Restore them from the launcher payload.');
  }
  const dir = join(game, 'appdata', 'zonem');
  if (existsSync(join(dir, 'test.flag'))) throw Error('Game is in test mode.');
  const marker = join(dir, 'replica.txt');
  let bridge, child, exited, failure, boot, packs, markerWritten, playError;
  const cancel = () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
  };
  try {
    signal?.throwIfAborted();
    if (packTools) {
      console.log('Verifying required assets in the local Packs folder…');
      packs = await packTools.installLocalPacks(home, packManifest);
    }
    signal?.throwIfAborted();
    const loaded = await selectNativeResume(game, checked.scope, checked.resume);
    const resume = createResumeMarker(game, checked.scope, checked.resume, loaded,
      { playerId: config.identity?.id ?? config.id });
    if (checked.resume && !loaded) console.log('No matching verified native checkpoint. Starting a fresh character.');
    signal?.throwIfAborted();
    mkdirSync(dir, { recursive: true });
    for (const name of [
      'actor.txt',
      'travel.txt',
      'world.txt',
      'world.txt.tmp',
      'link.txt',
      'scene.txt',
      'scene.txt.tmp',
      'native.txt',
      'native-test.txt',
      'weapon-test.txt',
      'sky-target.txt',
      'sky.txt',
    ]) {
      const old = join(dir, name);
      if (existsSync(old)) unlinkSync(old);
    }
    boot = prepareGame(game, loaded);
    writeFileSync(marker, 'client');
    markerWritten = true;
    bridge = startBridge(dir, config, {
      ...(resume ? { resume } : {}),
      onEvent(msg) {
        if (msg.type === 'welcome') {
          try {
            if (packTools) packTools.checkWelcomePacks(packManifest, msg);
            else if (Object.hasOwn(msg, 'packs'))
              throw Error('The host must advertise its asset packs in the launch check before you can join.');
            if (resume && !resume.acceptWelcome(msg) && loaded)
              throw Error('The server did not confirm the native checkpoint character. Rejoin after the host checks persistence.');
          } catch (error) {
            failure = error;
            try { bridge.stop(); } finally { cancel(); }
            return;
          }
          console.log('Connected as ' + (config.identity?.name ?? msg.id) + ' in ' + (levelNames[msg.spawn?.level] ?? 'Cordon') + '.');
          try {
            personal.record(file);
          } catch {
            console.log('Unable to save server history.');
          }
        }
        if (msg.type === 'outside') console.log('Return to a supported map to reconnect.');
        if (msg.type === 'zone') console.log(msg.accepted
          ? 'Entered ' + (levelNames[msg.spawn.level] ?? 'unknown map') + '.'
          : 'Crossing unavailable. Returning to the last saved position.');
        if (msg.type === 'retry')
          console.log('Connection lost. Reconnecting in ' + Math.ceil(msg.delay / 1000) + ' s…');
        onEvent?.(msg);
      },
      onError(error) {
        failure = error;
        console.log('Disconnected. Close Anomaly and rejoin.');
      },
    });
    child = spawn(executable, boot.args, { cwd: game, windowsHide: true, stdio: 'ignore' });
    exited = once(child, 'exit');
    signal?.addEventListener('abort', cancel, { once: true });
    console.log(loaded ? 'Starting Anomaly from a verified native checkpoint…' : 'Starting Anomaly in Cordon…');
    onStart?.({ bridge, child, dir });
    const [code] = await exited;
    if (failure) throw failure;
    if (code !== 0) throw Error('Anomaly closed with exit code ' + code + '. Check Game/appdata/logs.');
  } catch (error) {
    playError = error;
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    const cleanupErrors = [];
    for (const cleanup of [
      () => bridge?.stop(),
      async () => {
        cancel();
        await exited?.catch(() => {});
      },
      () => { if (markerWritten && existsSync(marker)) unlinkSync(marker); },
      () => boot?.restore(),
      () => packs?.cleanup(),
    ]) {
      try { await cleanup(); } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) {
      throw new AggregateError(playError ? [playError, ...cleanupErrors] : cleanupErrors,
        playError ? playError.message + ' Launcher cleanup was incomplete.' : cleanupErrors[0].message);
    }
  }
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'import') {
      const text = readFileSync(resolve(arg), 'utf8');
      let descriptor;
      try {
        descriptor = JSON.parse(text.replace(/^\uFEFF/, ''));
      } catch {}
      if (descriptor?.type === 'zonem-directory') {
        (await loadBrowser()).browser(home, query).configure(descriptor);
        console.log('Directory saved');
        process.exit(0);
      }
      const invite = profile(text);
      mkdirSync(invites, { recursive: true });
      const key = createHash('sha256')
        .update(JSON.stringify([invite.host, invite.port, invite.id]))
        .digest('hex')
        .slice(0, 24);
      writeFileSync(join(invites, key + '.json'), JSON.stringify(invite), { mode: 0o600 });
      console.log('Added ' + invite.host);
    } else if (cmd === 'remove') {
      if (!listInvites().includes(arg)) throw Error('Unknown invite');
      unlinkSync(join(invites, arg));
      (await loadBrowser()).browser(home, query).forget(arg);
    } else if (cmd === 'export-profile' || cmd === 'restore-profile') {
      const { exportProfile, restoreProfile } = existsSync(join(payload, 'launcher/profiles.mjs'))
        ? await import('./payload/launcher/profiles.mjs')
        : await import('./profiles.mjs');
      const { createInterface } = await import('node:readline');
      const lines = createInterface({ input: process.stdin, terminal: false });
      let password;
      try {
        for await (const line of lines) {
          password = line;
          break;
        }
      } finally {
        lines.close();
      }
      if (!password || !arg) throw Error('Choose a backup file and enter its password.');
      const action = cmd === 'restore-profile' ? restoreProfile : exportProfile;
      await action(home, resolve(arg), password);
      console.log(cmd === 'restore-profile' ? 'Profile restored' : 'Backup saved');
    } else if (cmd === 'name') {
      if (!arg) throw Error('Enter a player name.');
      const { name, id } = (await loadBrowser()).player(home, arg);
      console.log(JSON.stringify({ name, id }));
    } else if (['list', 'direct', 'trust', 'favorite'].includes(cmd)) {
      const catalog = (await loadBrowser()).browser(home, query);
      if (cmd === 'list') console.log(JSON.stringify(arg ? await catalog.list(arg, browse) : await browse()));
      else if (cmd === 'direct') console.log(JSON.stringify(await catalog.direct(arg)));
      else if (cmd === 'trust') catalog.trust(arg);
      else catalog.favorite(arg);
    } else if (cmd === 'check') console.log((await (await updater()).available(home))?.version ?? '');
    else if (cmd === 'update') await (await updater()).stageUpdate(home);
    else if (cmd === 'play')
      await play(arg, {
        getPassword: async () => {
          const { createInterface } = await import('node:readline');
          const lines = createInterface({ input: process.stdin, terminal: false });
          const timer = setTimeout(() => lines.close(), 3000);
          try {
            for await (const line of lines) return line;
          } finally {
            clearTimeout(timer);
            lines.close();
          }
        },
      });
    else throw Error('Unknown launcher action');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
