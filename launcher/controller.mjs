import {
  readdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  renameSync,
  realpathSync,
} from 'node:fs';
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
const scripts = ['client/gamedata/scripts/zonem.script', 'client/gamedata/scripts/zonem_render.script', 'client/gamedata/scripts/zonem_loot.script', 'client/gamedata/scripts/zonem_admin.script', 'client/gamedata/scripts/zonem_ui.script', 'client/gamedata/scripts/zonem_menu.script', 'client/gamedata/scripts/zonem_loadout.script'];
const levelNames = {
  k00_marsh: 'Great Swamps',
  l01_escape: 'Cordon',
  l02_garbage: 'Garbage',
  l03_agroprom: 'Agroprom',
  k01_darkscape: 'Darkscape',
  l04_darkvalley: 'Dark Valley',
  l05_bar: 'Bar',
  l06_rostok: 'Wild Territory',
  l07_military: 'Army Warehouses',
  l08_yantar: 'Yantar',
  l09_deadcity: 'Dead City',
  l10_limansk: 'Limansk',
  l10_radar: 'Radar',
  l10_red_forest: 'Red Forest',
  l11_hospital: 'Hospital',
  l11_pripyat: 'Pripyat',
  l12_stancia: 'CNPP South',
  l12_stancia_2: 'CNPP North',
  l13_generators: 'Generators',
  k02_trucks_cemetery: 'Truck Cemetery',
  y04_pole: 'Meadow',
};
export const payloadFiles = [
  'client/bridge.mjs',
  'dedicated/admin-items.json',
  'src/identity.mjs',
  'src/food.mjs',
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
  'src/maps.mjs',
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

export async function query(config, build, verify = false) {
  const { host, port, secure, caPem, id, token, identity, password } = config;
  const auth = verify && identity ? await loadIdentity() : null;
  const start = performance.now();
  const socket = secure
    ? tls.connect({ host, port, ca: caPem, servername: net.isIP(host) ? undefined : host })
    : net.connect({ host, port });
  const timer = setTimeout(() => socket.destroy(Error('Server timeout')), 3000);
  try {
    await once(socket, secure ? 'secureConnect' : 'connect');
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
          return Object.hasOwn(msg, 'packs') ? (await loadPacks()).sessionPackManifest(msg) : undefined;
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

// In the stock 1.5.3 DX11 weapon-dot shader, p_flat already supplies
// TEXCOORD0. Some variations fail compilation with X3536 on a cold cache.
// Derive the loose file locally from the operator's verified archive.
export function stageWeaponShader(root, { terrain = false } = {}) {
  const nothing = () => {};
  const stock = join(root, 'db', 'shaders.db0');
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  if (!existsSync(stock) || lstatSync(stock).size !== 935729) return nothing;
  const archive = readFileSync(stock);
  if (hash(archive) !== 'f18413b82890ea43bc55ec50df2c6477d451c8dabfe09cc4b5c040f0ee8de669') return nothing;
  const source = archive.subarray(687701,687701+633);
  if (hash(source) !== 'edff489264b46590e0fb546a3a755ed47a7cc20b3d0896221c313550a61dd5bb')
    throw Error('Unexpected Anomaly shader layout');
  const bytes = Buffer.from(source.toString('latin1').replace(', float2 tc0: TEXCOORD0',''), 'latin1');
  let directory = root;
  for (const folder of ['gamedata','shaders','r3']) {
    directory = join(directory,folder);
    if (!existsSync(directory)) mkdirSync(directory);
    if (!lstatSync(directory).isDirectory()) throw Error('Expected a local shader directory');
  }
  const staged = [];
  function stage(name, data) {
    const file = join(directory,name);
    if (lstatSync(file,{throwIfNoEntry:false})) return;
    writeFileSync(file,data,{flag:'wx'});
    staged.push({file, data, original:lstatSync(file,{bigint:true})});
  }
  function restore() {
    for (const {file,data,original} of staged) {
      const current = lstatSync(file,{throwIfNoEntry:false,bigint:true});
      if (current?.isFile() && current.ino===original.ino && current.dev===original.dev &&
          current.size===original.size && readFileSync(file).equals(data)) unlinkSync(file);
    }
  }
  try {
    stage('models_lfo_light_dot_weapons.ps',bytes);
    // R4 selects a third landscape pass beyond 240 m even without SSFX.
    // Use the stock middle-distance pixel shader with the same base vertex
    // shader instead of Monolith's single-output screen-space fallback.
    if (terrain && !existsSync(join(directory,'deffer_terrain_high_flat_d.ps')))
      stage('deffer_terrain_low_flat.ps', Buffer.from('#include "deffer_impl_flat.ps"\r\n'));
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}

export function prepareGame(root, { worker = false } = {}) {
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
      'rs_screenmode windowed\nvid_mode 1280x720\ng_always_active on\nkeypress_on_start off\n' +
        (worker ? 'texture_lod 4\n' : ''),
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
  let restoreShader;
  const restore = () => {
    if (existsSync(settings)) unlinkSync(settings);
    if (existsSync(backup)) renameSync(backup, settings);
    restoreShader?.();
  };
  try {
    restoreShader=stageWeaponShader(root,{terrain:true});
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
    restoreShader?.();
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
      'server(all/single/alife/new)',
      'client(localhost)',
    ],
  };
}

export function verifyGameScripts() {
  for (const script of scripts) {
    // Pre-0.6 updaters replace only scripts already present in Game.
    const destination=join(game,script.slice(7));
    if(scripts.indexOf(script) >= 2 && !existsSync(destination)) {
      const directory=join(game,'gamedata/scripts');
      if(realpathSync(directory)!==join(realpathSync(game),'gamedata/scripts')) throw Error('Unexpected scripts directory.');
      writeFileSync(destination,readFileSync(join(payload,script)),{flag:'wx'});
    }
    if (!readFileSync(join(payload, script)).equals(readFileSync(join(game, script.slice(7)))))
      throw Error('Installed ZoneM scripts do not match this build. Restore them from the launcher payload.');
  }
}

export async function play(file, options) {
  const content = await import('./payload/launcher/content.mjs');
  if (options?.stashView !== undefined && options.stashView !== false &&
      (options.stashView?.disposable !== true || !content.customClientEngine))
    throw Error('Stash Use requires an explicit disposable custom-engine playtest');
  if (!content.customClientEngine) return playSession(file, options, content.verifyContent);
  const { withClientEngine } = await import('./payload/launcher/client-engine.mjs');
  return playSession(file, options, content.verifyContent, (launch) => withClientEngine(home, home, {
    custom: content.customClientEngine, upstream: content.upstreamClientEngine,
  }, launch, { verifyStock: () => content.verifyContent(home, { stockEngine: true }) }));
}

async function playSession(
  file,
  { onStart, onEvent, signal, password, getPassword, profileDir, catalogRoot, stashView } = {},
  verifyContent,
  withEngine = (launch) => launch(),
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
  if (stashView && (catalog || !config.secure)) throw Error('Stash Use requires a private TLS invite');
  const status = await query(config, PLAYTEST);
  if (!status.joinable) throw Error(status.reason);
  if (catalog && !status.profiles) throw Error('This server requires a private invite.');
  if (catalog && status.password) {
    config.password = password ?? (await getPassword?.());
    if (!config.password) throw Error('A server password is required.');
  }
  console.log('Verifying Monolith and game files. The first check can take several minutes…');
  signal?.throwIfAborted();
  return withEngine(() => launchSession(config, file, { personal, signal, onStart, onEvent, verifyContent, PLAYTEST, startBridge, stashView }));
}

async function launchSession(config, file, { personal, signal, onStart, onEvent, verifyContent, PLAYTEST, startBridge, stashView }) {
  await verifyContent(home);
  const packManifest = await query(config, PLAYTEST, true);
  const packTools = packManifest === undefined ? null : await loadPacks();
  verifyGameScripts();
  const dir = join(game, 'appdata', 'zonem');
  if (existsSync(join(dir, 'test.flag'))) throw Error('Game is in test mode.');
  const marker = join(dir, 'replica.txt');
  let bridge, child, exited, failure, boot, packs, privateStash, markerWritten, playError;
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
    mkdirSync(dir, { recursive: true });
    for (const name of [
      'actor.txt',
      'ui-ready.txt', 'ui-command.txt', 'ui-state.txt',
      'mod.txt', 'mod.txt.tmp', 'mod-ack.txt',
      'travel.txt',
      'world.txt',
      'world.txt.tmp',
      'link.txt',
      'scene.txt',
      'scene.txt.tmp',
      'native.txt',
      'native-test.txt', 'sync-status.txt', 'sync-error.txt',
      'weapon-test.txt',
      'sky-target.txt',
      'sky.txt',
    ]) {
      const old = join(dir, name);
      if (existsSync(old)) unlinkSync(old);
    }
    if (stashView) {
      const { stagePrivateStashView } = await import('./payload/launcher/stash-view.mjs');
      privateStash = stagePrivateStashView(game,payload,config,stashView);
    }
    boot = prepareGame(game);
    writeFileSync(marker, 'client');
    markerWritten = true;
    bridge = startBridge(dir, config, {
      ...(privateStash && { stash: privateStash.stash }),
      onEvent(msg) {
        if (msg.type === 'welcome') {
          try {
            if (packTools) packTools.checkWelcomePacks(packManifest, msg);
            else if (Object.hasOwn(msg, 'packs'))
              throw Error('The host must advertise its asset packs in the launch check before you can join.');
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
    console.log('Starting Anomaly in Cordon…');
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
      () => privateStash?.close(),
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
