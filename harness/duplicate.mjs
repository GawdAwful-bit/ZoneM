import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const host = '127.0.0.1';
const load = (path) => import(pathToFileURL(path).href);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });

export function observe(client, message) {
  if (message.type === 'welcome') client.welcome = message;
  if (message.type === 'actor') client.actor = message;
  if (message.type === 'state') client.state = message;
}

async function waitFor(label, condition, signal, timeout = 12000) {
  const deadline = performance.now() + timeout;
  for (;;) {
    signal.throwIfAborted();
    if (condition()) return;
    if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}`);
    await sleep(40, undefined, { signal });
  }
}

function onlineTogether(alpha, bravo, server) {
  const ids = [alpha.id, bravo.id].sort();
  return server.stats().online === 2 && [alpha, bravo].every((c) =>
    c.actor?.level === 'l01_escape' && c.welcome?.id === c.id &&
    c.state?.ack > 0 && c.state.players.map(({ id }) => id).sort().join(',') === ids.join(','),
  );
}

function attempt(connect, config, actor, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let session;
    function finish(error, frame) {
      signal.removeEventListener('abort', abort);
      session?.close();
      if (error) reject(error);
      else resolve(frame);
    }
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      session = connect(config, actor, (frame) => finish(null, frame), finish);
    } catch (error) {
      finish(error);
    }
  });
}

// The controller's bridge has no identity switch. Leave the native actor alive
// while one short session uses its pose, then recreate Bravo's stock bridge.
export async function exerciseDuplicate({ alpha, bravo, server, connect, signal, checkActors }) {
  assert.ok(onlineTogether(alpha, bravo, server), 'Expected two authenticated Cordon players');
  const originalAlpha = alpha.welcome;
  const originalBravo = bravo.welcome;
  assert.notEqual(originalAlpha.characterId, originalBravo.characterId);
  assert.ok(originalAlpha.characterId && originalBravo.characterId && originalAlpha.worldId);
  assert.equal(originalBravo.worldId, originalAlpha.worldId);

  const nativeBravo = bravo.actor;
  bravo.bridge.stop();
  await waitFor('only Alpha to remain online', () => {
    checkActors();
    return server.stats().online === 1 && alpha.state?.players.length === 1 && alpha.state.players[0].id === alpha.id;
  }, signal);
  const alphaTick = alpha.state.tick;
  const profile = { ...alpha.config, run: randomUUID() };
  const frame = await attempt(connect, profile, nativeBravo, AbortSignal.any([signal, AbortSignal.timeout(12000)]));
  assert.deepEqual(frame, { type: 'error', code: 'ALREADY_ONLINE' });
  assert.equal(server.stats().online, 1);
  assert.equal(alpha.welcome, originalAlpha, 'Alpha rejoined during the duplicate attempt');
  checkActors();

  bravo.actor = bravo.state = bravo.welcome = undefined;
  bravo.bridge = bravo.reconnect();
  await waitFor('Bravo to rejoin on its original character', () => {
    checkActors();
    if (bravo.welcome) {
      assert.equal(bravo.welcome.worldId, originalBravo.worldId);
      assert.equal(bravo.welcome.characterId, originalBravo.characterId);
    }
    assert.equal(alpha.welcome, originalAlpha, 'Alpha rejoined during Bravo recovery');
    return alpha.state?.tick > alphaTick && onlineTogether(alpha, bravo, server);
  }, signal);
  return { code: frame.code, worldId: originalBravo.worldId, alpha: originalAlpha.characterId, bravo: originalBravo.characterId };
}

async function freePort() {
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function installation(path) {
  const root = realpathSync(path);
  const game = realpathSync(join(root, 'Game'));
  if (game !== join(root, 'Game')) throw Error('Use an installation with its own physical Game directory');
  const app = join(game, 'appdata');
  if (entry(app) && realpathSync(app) !== app) throw Error('Use a physical appdata directory');
  const mailbox = join(app, 'zonem');
  const saveDir = join(app, 'zonem_saves');
  if (entry(mailbox) || entry(saveDir)) throw Error('Use disposable installations with fresh ZoneM game data');
  return { root, game, mailbox, saveDir };
}

function cleanGame(client) {
  if (!client.ownsMailbox) return;
  if (entry(client.mailbox)) {
    if (!entry(client.mailbox).isDirectory() || realpathSync(client.mailbox) !== client.mailbox)
      throw Error('Refusing to remove an unexpected fixture mailbox');
    rmSync(client.mailbox, { recursive: true });
  }
  // The launcher creates this directory during boot. Preserve any unexpected save.
  if (entry(client.saveDir)) {
    if (!entry(client.saveDir).isDirectory() || realpathSync(client.saveDir) !== client.saveDir)
      throw Error('Refusing to remove an unexpected native save directory');
    try { rmdirSync(client.saveDir); }
    catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
  }
}

async function main(values) {
  if (!values.alpha || !values.bravo || !values.server)
    throw Error('Provide --alpha, --bravo and --server package directories.');
  const [alpha, bravo] = [installation(values.alpha), installation(values.bravo)];
  if (alpha.game === bravo.game) throw Error('Use two separate disposable game installations');

  const fixture = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'zonem-duplicate-')));
  const control = new AbortController();
  const stop = () => control.abort(Error('Duplicate login fixture interrupted'));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const signal = AbortSignal.any([control.signal, AbortSignal.timeout(300000)]);
  const clients = [alpha, bravo];
  let server, result, failure;
  try {
    const packageDir = realpathSync(values.server);
    const { run } = await load(join(packageDir, 'server.mjs'));
    const { provision } = await load(join(packageDir, 'provision.mjs'));
    const dir = join(fixture, 'server');
    mkdirSync(dir);
    copyFileSync(join(packageDir, 'server.cfg.example'), join(dir, 'server.cfg.example'));
    const port = await freePort();
    const { local } = provision(dir, { name: 'ZoneM duplicate fixture', host, bind: host, players: 'fixture', port: String(port) });
    const cfg = join(dir, 'server.cfg');
    const config = readFileSync(cfg, 'utf8');
    if (!/^allowProfiles=false\r?$/m.test(config) || !/^public=false\r?$/m.test(config))
      throw Error('Expected a private server package template with configurable profiles');
    writeFileSync(cfg, config.replace(/^allowProfiles=false/m, 'allowProfiles=true'));
    const { caPem } = JSON.parse(readFileSync(join(local, 'player-fixture.json'), 'utf8'));
    const fingerprint = new X509Certificate(caPem).fingerprint256;
    server = await run(dir);

    for (const [index, client] of clients.entries()) {
      const controller = await load(join(client.root, 'controller.mjs'));
      const payload = join(client.root, 'payload');
      const { browser, player } = await load(join(payload, 'launcher/browser.mjs'));
      const { PLAYTEST } = await load(join(payload, 'src/world.mjs'));
      const { startBridge } = await load(join(payload, 'client/bridge.mjs'));
      const catalogRoot = join(fixture, index === 0 ? 'alpha' : 'bravo');
      const profileDir = join(catalogRoot, 'Profile');
      client.id = player(catalogRoot, index === 0 ? 'Alpha' : 'Bravo', profileDir).id;
      const catalog = browser(catalogRoot, controller.query, profileDir);
      const listing = await catalog.direct(`${host}:${port}`);
      assert.equal(listing.fingerprint, fingerprint, 'Unexpected fixture TLS certificate');
      assert.ok(listing.joinable && listing.profiles, 'The loopback fixture did not allow profile logins');
      catalog.trust(listing.file);
      client.config = { ...catalog.config(listing.file), build: PLAYTEST, run: randomUUID() };
      client.reconnect = () => startBridge(client.mailbox, client.config, {
        onEvent: (message) => observe(client, message),
        onError: (error) => control.abort(error),
      });
      mkdirSync(join(client.game, 'appdata'), { recursive: true });
      mkdirSync(client.mailbox);
      client.ownsMailbox = true;
      client.task = controller.play(listing.file, {
        signal, catalogRoot, profileDir,
        onStart({ bridge, child, dir: mailbox }) {
          assert.equal(mailbox, client.mailbox);
          client.bridge = bridge;
          client.child = child;
          writeFileSync(join(mailbox, 'test.flag'), '', { flag: 'wx' });
        },
        onEvent: (message) => observe(client, message),
      }).then(() => {
        if (!client.quitting) control.abort(Error('A native fixture exited before verification'));
      }, (error) => {
        client.exitError = error;
        if (!client.quitting) control.abort(error);
      });
    }

    await waitFor('two native profile logins', () => onlineTogether(alpha, bravo, server.server), signal, 180000);
    const pids = clients.map(({ child }) => child?.pid);
    assert.ok(pids.every(Boolean) && pids[0] !== pids[1], 'Expected two distinct Anomaly processes');
    const checkActors = () => clients.forEach(({ child }, index) => {
      assert.equal(child.pid, pids[index]);
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
    });
    const { connect } = await load(join(bravo.root, 'payload/client/session.mjs'));
    result = await exerciseDuplicate({ alpha, bravo, server: server.server, connect, signal, checkActors });
    for (const client of clients) {
      client.quitting = true;
      client.bridge.issue('quit');
    }
    await waitFor('both native fixtures to quit', () => clients.every(({ child }) =>
      child.exitCode !== null || child.signalCode !== null), signal);
    await Promise.all(clients.map(({ task }) => task));
    for (const client of clients) if (client.exitError) throw client.exitError;
  } catch (error) {
    failure = error;
  } finally {
    for (const client of clients) client.quitting = true;
    control.abort();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    const errors = [];
    await Promise.all(clients.map(async (client) => {
      try { client.bridge?.stop(); } catch (error) { errors.push(error); }
      await client.task;
      if (client.exitError instanceof AggregateError) errors.push(client.exitError);
      try { cleanGame(client); } catch (error) { errors.push(error); }
    }));
    try { await server?.stop(); } catch (error) { errors.push(error); }
    try {
      if (!entry(fixture)?.isDirectory() || realpathSync(fixture) !== fixture)
        throw Error('Refusing to remove an unexpected fixture directory');
      rmSync(fixture, { recursive: true, force: true });
    } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors, 'Duplicate fixture cleanup failed');
  }
  if (failure) throw failure;
  console.log(`PASS ${result.code}; Bravo recovered the original character on the same native process`);
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    alpha: { type: 'string' }, bravo: { type: 'string' }, server: { type: 'string' },
  } });
  await main(values);
}
