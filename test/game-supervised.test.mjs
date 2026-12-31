import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync,
  truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { profile, query } from '../launcher/controller.mjs';
import { provision } from '../dedicated/provision.mjs';
import { assertRestored, paired, planDirectories, stageGame, startSupervisor } from '../harness/game-supervised.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-game-supervised-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test('fresh output path and separate sources protect input directories', (t) => {
  const root = temp(t);
  const options = Object.fromEntries(['alpha', 'bravo', 'server', 'worker', 'root']
    .map((key) => [key, join(root, key)]));
  for (const key of ['alpha', 'bravo', 'server', 'worker']) mkdirSync(options[key]);
  assert.equal(planDirectories(options).root, options.root);
  assert.throws(() => planDirectories({ ...options, bravo: options.alpha }), /separate/);
  assert.throws(() => planDirectories({ ...options, root: join(options.alpha, 'run') }), /outside/);
  assert.throws(() => planDirectories({ ...options, root: options.server }), /new --root/);
});

function gameFixture(root) {
  const game = join(root, 'Game');
  mkdirSync(join(game, 'db', 'levels'), { recursive: true });
  mkdirSync(join(game, 'appdata'));
  mkdirSync(join(game, 'gamedata'));
  writeFileSync(join(game, 'fsgame.ltx'), '$app_data_root$ = true | false | $fs_root$ | appdata\\\n');
  return game;
}

test('archive linking is opt-in and shares only large numbered archives under Game/db', async (t) => {
  const root = temp(t);
  const game = gameFixture(root);
  const copied = join(root, 'copy');
  const linked = join(root, 'linked');
  const archives = join('db', 'levels');
  const packed = join(archives, 'cordon.DB0');
  const ordinary = [
    [join(archives, 'small.db1'), false], [join('db', 'state.db'), true],
    [join('db', 'state.db0-wal'), true], [join('gamedata', 'addon.db0'), true],
  ];
  for (const [name, large] of [[packed, true], ...ordinary]) {
    const path = join(game, name);
    writeFileSync(path, 'fixture');
    if (large) truncateSync(path, 16 * 1024 * 1024);
  }
  writeFileSync(join(game, 'appdata', 'savedgame'), 'existing save');
  if (process.platform === 'win32') {
    const readonly = join(archives, 'readonly.db0');
    writeFileSync(join(game, readonly), 'fixture');
    truncateSync(join(game, readonly), 16 * 1024 * 1024);
    chmodSync(join(game, readonly), 0o444);
    ordinary.push([readonly, true]);
  }

  await stageGame(game, copied);
  assert.equal(statSync(join(copied, packed)).nlink, 1);
  const aliases = [];
  await stageGame(game, linked, aliases);
  assert.deepEqual(aliases, [join(linked, packed)]);
  const original = statSync(join(game, packed), { bigint: true });
  const shared = statSync(join(linked, packed), { bigint: true });
  assert.equal(shared.dev, original.dev);
  assert.equal(shared.ino, original.ino);
  assert.equal(shared.nlink, 2n);
  for (const [path] of ordinary) assert.equal(statSync(join(linked, path)).nlink, 1, path);
  assert(!existsSync(join(linked, 'appdata')));
  unlinkSync(join(linked, packed));
  assert.equal(statSync(join(game, packed)).nlink, 1);
  assert.equal(readFileSync(join(game, 'appdata', 'savedgame'), 'utf8'), 'existing save');
});

test('archive staging rejects a redirected archive directory', async (t) => {
  const root = temp(t);
  const game = gameFixture(root);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  const redirect = join(game, 'db', 'redirect');
  symlinkSync(outside, redirect, 'junction');
  const aliases = [];
  await assert.rejects(stageGame(game, join(root, 'linked'), aliases), /Expected a local file or directory/);
  assert.deepEqual(aliases, []);
});

function recoveryEvidence() {
  const worldId = '5'.repeat(32);
  const clients = ['alpha', 'bravo'].map((id, index) => {
    const spawn = { level: 'l01_escape', x: index, y: 2, z: 3, yaw: 0.5 };
    const welcome = { id, worldId, characterId: 'character-' + id, spawn };
    return {
      id,
      actor: { ...spawn, peers: 1, seq: 22 },
      welcomes: [{ ...welcome, restored: false }, { ...welcome, restored: true }],
    };
  });
  const world = {
    meta: { world_id: worldId, epoch: '12345678', schema: '1' },
    characters: clients.map(({ id, welcomes }) => ({
      player: id, character_id: welcomes[0].characterId, ...welcomes[0].spawn,
    })),
  };
  for (const [index, client] of clients.entries()) {
    const other = clients[1 - index];
    client.state = { ack: 20, players: clients.map(({ id, actor }) => ({ id, ...actor })) };
    client.render = { seq: 22, objects: [{ id: other.id, ...other.actor, height: 1.75 }] };
  }
  return { clients, world };
}

test('recovery evidence rejects stale frames, duplicate peers and changed world or character state', () => {
  const { clients, world } = recoveryEvidence();
  const after = structuredClone(world);
  assert(paired(clients));
  assertRestored(clients, world, after);

  clients[0].render.seq--;
  assert(!paired(clients));
  clients[0].render.seq++;
  clients[0].render.objects.push(clients[0].render.objects[0]);
  assert(!paired(clients));
  clients[0].render.objects.pop();
  clients[0].state.players.push(clients[0].state.players[0]);
  assert(!paired(clients));

  after.meta.epoch = '12345';
  assert.throws(() => assertRestored(clients, world, after), /metadata/);
  after.meta.epoch = world.meta.epoch;
  clients[0].welcomes[1].spawn = { ...clients[0].welcomes[1].spawn, x: 10 };
  assert.throws(() => assertRestored(clients, world, after), /restored spawn/);
  clients[0].welcomes[1].spawn = clients[0].welcomes[0].spawn;
  clients[1].actor.yaw = 1.5;
  assert.throws(() => assertRestored(clients, world, after), /game actor/);
  clients[0].welcomes.push(clients[0].welcomes[1]);
  assert.throws(() => assertRestored(clients, world, after), /one replacement welcome/);
});

test('the dedicated child receives an external hard kill and the real supervisor replaces it on the same TLS endpoint',
  { timeout: 20000 }, async (t) => {
    const root = temp(t);
    const server = join(root, 'server');
    const directory = join(root, 'supervisor');
    mkdirSync(server, { mode: 0o700 });
    mkdirSync(directory, { mode: 0o700 });
    const listener = net.createServer();
    await new Promise((ready, fail) => {
      listener.once('error', fail);
      listener.listen(0, '127.0.0.1', ready);
    });
    const { port } = listener.address();
    await new Promise((done) => listener.close(done));
    writeFileSync(join(server, 'server.cfg'),
      'host=127.0.0.1\nmaxPlayers=2\npersistCharacters=true\n');
    const { local } = provision(server, { name: 'Disposable TLS', host: '127.0.0.1', bind: '127.0.0.1',
      port: String(port), players: 'alpha,bravo' });
    const invite = profile(readFileSync(join(local, 'player-alpha.json'), 'utf8'));
    assert(invite.secure && invite.caPem);
    writeFileSync(join(server, 'server.mjs'),
      'export { run } from ' + JSON.stringify(new URL('../dedicated/server.mjs', import.meta.url).href) + ';\n');
    const child = startSupervisor({
      directory, server, supervisor: fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url)),
    });
    async function waitForPid(index) {
      for (;;) {
        t.signal.throwIfAborted();
        child.check();
        if (child.pids[index]) return child.pids[index];
        await delay(30, undefined, { signal: t.signal });
      }
    }
    try {
      const first = await waitForPid(0);
      assert((await query(invite)).online);
      child.crash();
      const second = await waitForPid(1);
      assert.notEqual(first, second);
      assert.match(child.output, /Server exited \((?:SIGKILL|1)\)\. Restart 1 of 1/);
      assert((await query(invite)).online);
      assert.deepEqual(await child.stop(), { code: 0, signal: null });
      assert.deepEqual(child.pids, [first, second]);
    } finally {
      await child.stop();
    }
  });
