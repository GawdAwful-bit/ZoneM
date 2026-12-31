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

test(
  'Windows package runs setup.bat from a folder with spaces',
  { skip: process.platform !== 'win32', timeout: 15000 },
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
    const setup = spawnSync('cmd.exe', ['/d', '/c', 'setup.bat'], {
      cwd: output,
      input: 'Tonight\r\n192.0.2.11\r\nhost,guest\r\n25371\r\n',
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(setup.status, 0, 'setup.bat did not complete');
    const check = spawnSync('powershell.exe',
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','allow-port.ps1','-CheckConfig'],
      {cwd:output,encoding:'utf8',timeout:6000});
    assert.equal(check.status,0,'firewall helper rejected generated settings');
    assert.equal(check.stdout.trim(),'25371');
    assert.ok(setup.stdout.includes('Player invites:'));
    assert.ok(!/[a-f0-9]{64}|PRIVATE KEY/.test(setup.stdout + setup.stderr));
    const config = loadConfig(output);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.port, 25371);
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
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(headless.status, 0, 'headless provisioning did not complete');
    assert.ok(!/[a-f0-9]{64}|PRIVATE KEY/.test(headless.stdout + headless.stderr));
    assert.equal(loadConfig(directory).host, '127.0.0.1');
  },
);
