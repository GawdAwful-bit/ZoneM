import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { provision } from '../dedicated/provision.mjs';
import { loadConfig } from '../dedicated/server.mjs';

const read = (path) => readFileSync(path, 'utf8');
const parse = (path) => JSON.parse(read(path));
const makeDir = (t) => {
  const temp = tmpdir();
  const dir = mkdtempSync(join(temp, 'zonem provision '));
  t.after(() => {
    if (dirname(dir) === temp) rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};
const options = { name: 'Tonight', host: 'play.example.test', players: 'host, guest', port: '25371' };
const keys = ['host', 'port', 'id', 'token', 'secure', 'caPem'];

function installedGame(t) {
  const game = join(makeDir(t), 'ZoneM Game');
  for (const [name, value] of Object.entries({
    'bin/AnomalyDX11.exe': 'fixture, not an executable',
    'db/mods/00_modded_exes_gamedata.db0': 'Monolith archive fixture',
    'fsgame.ltx': '$app_data_root$ = true | false | $fs_root$ | appdata\\\r\n' +
      '$game_saves$ = true | false | $app_data_root$ | savedgames\\ | *.scop\r\n',
    'appdata/savedgames/local.scop': 'private launcher save',
    'gamedata/configs/axr_options.ltx': 'launcher settings',
    'gamedata/scripts/zonem.script': 'launcher script',
  })) {
    const file = join(game, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  }
  return game;
}

test(
  'provisions exact invites that authenticate local and advertised TLS identities',
  { timeout: 10000 },
  async (t) => {
    const directory = makeDir(t);
    const result = provision(directory, { ...options, bind: '127.0.0.1' });
    const config = loadConfig(directory);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, 25371);
    assert.equal(config.name, 'Tonight');
    assert.equal(config.simulationGame, '');
    assert.equal(config.npcCombat, false);
    const accounts = parse(config.accounts);
    const cert = read(config.tlsCert);
    for (const id of ['host', 'guest']) {
      const remote = parse(join(result.invites, `player-${id}.json`));
      const local = parse(join(result.local, `player-${id}.json`));
      assert.deepEqual(Object.keys(remote), keys);
      assert.deepEqual(Object.keys(local), keys);
      assert.equal(remote.host, 'play.example.test');
      assert.equal(local.host, '127.0.0.1');
      for (const invite of [remote, local]) {
        assert.equal(invite.port, config.port);
        assert.equal(invite.id, id);
        assert.equal(invite.secure, true);
        assert.ok(/^[a-f0-9]{64}$/.test(invite.token) && invite.token === accounts[id]);
        assert.ok(invite.caPem === cert);
      }
    }
    assert.ok(accounts.host !== accounts.guest);
    const server = tls.createServer({ cert, key: read(config.tlsKey) }, (socket) => socket.end());
    server.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    async function connect(settings) {
      const socket = tls.connect({ host: '127.0.0.1', port: server.address().port, ...settings });
      try {
        await once(socket, 'secureConnect');
        return socket.authorized;
      } finally {
        socket.destroy();
      }
    }
    assert.equal(await connect({ ca: cert }), true);
    assert.equal(await connect({ ca: cert, servername: options.host }), true);
    await assert.rejects(connect({ ca: cert, servername: 'wrong.example.test' }), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    await assert.rejects(connect({ servername: options.host }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  },
);

test('upgrades loopback configuration while preserving existing files and credentials', (t) => {
  const directory = makeDir(t);
  const configPath = join(directory, 'server.cfg');
  const accountsPath = join(directory, 'accounts.json');
  const existingConfig =
    '# local configuration\r\nname=Old\r\nhost=127.0.0.1\r\ndatabase=data/keep.sqlite\r\nlog=logs/keep.log\r\nmaxPlayers=12\r\nenabledModules=housing\r\n';
  const existingToken = 'a'.repeat(64);
  const existingAccounts = JSON.stringify({ stalker: existingToken });
  writeFileSync(configPath, existingConfig);
  writeFileSync(accountsPath, existingAccounts);
  mkdirSync(join(directory, 'invites'));
  const previousInvite = join(directory, 'invites', 'player-stalker.json');
  writeFileSync(previousInvite, 'original invite');
  const { invites } = provision(directory, { ...options, host: '192.0.2.11' });
  const config = loadConfig(directory);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.database, join(directory, 'data', 'keep.sqlite'));
  assert.equal(config.log, join(directory, 'logs', 'keep.log'));
  assert.equal(config.maxPlayers, 12);
  assert.deepEqual(config.enabled, ['housing']);
  assert.equal(read(join(dirname(invites), 'server.cfg.previous')), existingConfig);
  assert.ok(read(accountsPath) === existingAccounts);
  assert.ok(parse(join(invites, 'player-stalker.json')).token === existingToken);
  assert.equal(read(previousInvite), 'original invite');
  assert.equal(new X509Certificate(read(config.tlsCert)).checkIP('192.0.2.11'), '192.0.2.11');
  assert.throws(() => provision(directory, options), /already has a TLS or remote setup/);
  assert.equal(readdirSync(directory).filter((name) => name.startsWith('playtest-')).length, 1);
});

test('rejects invalid inputs before creating files and supports IPv6 SANs', (t) => {
  const directory = makeDir(t);
  for (const invalid of [
    { host: 'https://test.example' },
    { host: '0.0.0.0' },
    { port: '65536' },
    { players: 'Guest,guest' },
  ]) {
    assert.throws(() => provision(directory, { ...options, ...invalid }));
  }
  assert.deepEqual(readdirSync(directory), []);
  provision(directory, { ...options, host: '2001:db8::1', bind: '::' });
  const config = loadConfig(directory);
  assert.equal(config.host, '::');
  assert.ok(new X509Certificate(read(config.tlsCert)).checkIP('2001:db8::1'));
});

test('provisions a private Cordon worker while preserving configuration and launcher files', (t) => {
  const directory = makeDir(t);
  const game = installedGame(t);
  const previous = '# original\r\nlog=logs/keep.log\r\npersistSimulation=false\r\nnpcCombat=true\r\n';
  writeFileSync(join(directory, 'server.cfg'), previous);
  const { invites } = provision(directory, { ...options, game });
  const config = loadConfig(directory);
  assert.equal(config.simulationGame, join(dirname(invites), 'cordon'));
  assert.equal(config.persistSimulation, true);
  assert.equal(config.npcCombat, false);
  assert.equal(config.log, join(directory, 'logs', 'keep.log'));
  assert.equal(read(join(dirname(invites), 'server.cfg.previous')), previous);
  assert.equal(read(join(config.simulationGame, '.zonem-host')), 'ZoneM host worker\n');
  assert.equal(read(join(config.simulationGame, 'gamedata/configs/axr_options.ltx')), 'launcher settings');
  assert.equal(existsSync(join(config.simulationGame, 'appdata')), false);
  assert.equal(existsSync(join(config.simulationGame, 'gamedata/scripts/zonem.script')), false);
  assert.equal(read(join(game, 'appdata/savedgames/local.scop')), 'private launcher save');
  assert.equal(read(join(game, 'gamedata/scripts/zonem.script')), 'launcher script');
  assert.equal(existsSync(join(game, '.zonem-host')), false);
});

test('provisioning without --game preserves an existing worker configuration', (t) => {
  const directory = makeDir(t);
  const config = 'simulationGame=manual-worker\r\npersistSimulation=false\r\nnpcCombat=true\r\n';
  writeFileSync(join(directory, 'server.cfg'), config);
  const { invites } = provision(directory, options);
  assert.equal(loadConfig(directory).simulationGame, join(directory, 'manual-worker'));
  assert.equal(loadConfig(directory).persistSimulation, false);
  assert.equal(loadConfig(directory).npcCombat, true);
  assert.equal(read(join(dirname(invites), 'server.cfg.previous')), config);
  assert.equal(existsSync(join(dirname(invites), 'cordon')), false);
});

test('rejects missing, busy, malformed or overlapping Game sources without changing server state', (t) => {
  const directory = makeDir(t);
  const game = installedGame(t);
  const configPath = join(directory, 'server.cfg');
  const previous = '# existing settings\n';
  writeFileSync(configPath, previous);
  assert.throws(() => provision(directory, { ...options, npcCombat: true }), /requires --game/);
  assert.throws(() => provision(directory, { ...options, game: dirname(game) }), /installed ZoneM Game/);
  const nested = join(game, 'nested server');
  mkdirSync(nested);
  assert.throws(() => provision(nested, { ...options, game }), /outside the selected Game/);
  assert.deepEqual(readdirSync(nested), []);
  const layout = join(game, 'fsgame.ltx');
  const original = read(layout);
  writeFileSync(layout, original.replace('appdata\\', 'D:/external/'));
  assert.throws(() => provision(directory, { ...options, game }), /local appdata/);
  writeFileSync(layout, original);
  writeFileSync(join(game, 'gamedata/configs/axr_options.ltx.zonem-backup'), 'launcher running fixture');
  assert.throws(() => provision(directory, { ...options, game }), /Close the launcher game/);
  assert.equal(read(configPath), previous);
  assert.deepEqual(readdirSync(directory), ['server.cfg']);
});

test('rolls back a failed worker copy before changing server.cfg or invites', (t) => {
  const directory = makeDir(t);
  const game = installedGame(t);
  const configPath = join(directory, 'server.cfg');
  const previous = '# keep this configuration\r\n';
  writeFileSync(configPath, previous);
  symlinkSync(makeDir(t), join(game, 'external-assets'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => provision(directory, { ...options, game }), /Could not copy the private Cordon worker/);
  assert.equal(read(configPath), previous);
  assert.deepEqual(readdirSync(directory), ['server.cfg']);
  assert.equal(read(join(game, 'appdata/savedgames/local.scop')), 'private launcher save');
});

test(
  'Windows package runs setup.bat from a folder with spaces',
  { skip: process.platform !== 'win32', timeout: 45000 },
  (t) => {
    const directory = makeDir(t);
    const license = join(directory, 'fixture-license');
    const output = join(directory, 'packaged server');
    writeFileSync(license, 'fixture for checking package assembly');
    const packager = fileURLToPath(new URL('../dedicated/package.mjs', import.meta.url));
    const build = spawnSync(process.execPath, [packager, license, output], {
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(build.status, 0, 'package.mjs failed');
    assert.ok(existsSync(join(output, 'setup.bat')));
    assert.ok(read(join(output,'backup.mjs')).includes("import('./src/corpses.mjs')"));
    assert.ok(existsSync(join(output,'src','corpses.mjs')));
    const training = spawnSync(process.execPath, ['--input-type=module', '-e', "import './src/training.mjs'"],
      { cwd: output, timeout: 10000, encoding: 'utf8' });
    assert.equal(training.status, 0, training.stderr);
    const packagedConfig = read(join(output, 'server.cfg'));
    const setup = spawnSync('cmd.exe', ['/d', '/c', 'setup.bat'], {
      cwd: output,
      input: 'Tonight\r\n192.0.2.11\r\nhost,guest\r\n25371\r\n',
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(setup.status, 0, 'setup.bat did not complete');
    const check = spawnSync('powershell.exe',
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','allow-port.ps1','-CheckConfig'],
      {cwd:output,encoding:'utf8',timeout:30000,windowsHide:true});
    if(check.error)throw check.error;
    assert.equal(check.status,0,check.stderr || 'firewall helper rejected generated settings');
    assert.equal(check.stdout.trim(),'25371');
    assert.ok(setup.stdout.includes('Player invites:'));
    assert.ok(setup.stdout.includes('Mode: network-only.'));
    assert.doesNotMatch(setup.stdout + setup.stderr, /[a-f0-9]{64}|PRIVATE KEY|192\.0\.2\.11/);
    const config = loadConfig(output);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.port, 25371);
    const game = installedGame(t);
    writeFileSync(join(output, 'server.cfg'), packagedConfig);
    const interactive = spawnSync('cmd.exe', ['/d', '/c', 'setup.bat'], {
      cwd: output,
      input: `Native\r\n192.0.2.11\r\nhost,guest\r\n25371\r\n"missing Game"\r\n"${game}"\r\nyes\r\n`,
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(interactive.status, 0, interactive.stderr);
    assert.match(interactive.stdout, /Could not read that Game folder/);
    assert.match(interactive.stdout, /experimental NPC combat/);
    assert.doesNotMatch(interactive.stdout + interactive.stderr, /[a-f0-9]{64}|PRIVATE KEY|192\.0\.2\.11/);
    const interactiveConfig = loadConfig(output);
    assert.equal(interactiveConfig.npcCombat, true);
    assert.ok(existsSync(join(interactiveConfig.simulationGame, '.zonem-host')));
    const headless = spawnSync(
      join(output, 'node.exe'),
      [
        join(output, 'provision.mjs'),
        '--directory',
        directory,
        '--name',
        'Headless',
        '--host',
        'play.example.test',
        '--players',
        'host,guest',
        '--bind',
        '127.0.0.1',
        '--game',
        game,
        '--npc-combat',
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(headless.status, 0, 'headless provisioning did not complete');
    assert.ok(!/[a-f0-9]{64}|PRIVATE KEY/.test(headless.stdout + headless.stderr));
    const headlessConfig = loadConfig(directory);
    assert.equal(headlessConfig.host, '127.0.0.1');
    assert.equal(headlessConfig.persistSimulation, true);
    assert.equal(headlessConfig.npcCombat, true);
    assert.ok(existsSync(join(headlessConfig.simulationGame, '.zonem-host')));
  },
);
