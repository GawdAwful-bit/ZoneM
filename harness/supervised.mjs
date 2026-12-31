import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startBridge } from '../client/bridge.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const supervisor = fileURLToPath(new URL('../dedicated/supervisor.mjs', import.meta.url));
const serverModule = new URL('../dedicated/server.mjs', import.meta.url).href;
const crashCode = 73;
const ids = ['alpha', 'bravo'];
const coordinates = ({ level, x, y, z, yaw }) => ({ level, x, y, z, yaw });
const samePosition = (a, b) => a && b && a.level === b.level &&
  ['x', 'y', 'z', 'yaw'].every((key) => a[key] === b[key]);

async function loopbackPort() {
  const listener = createServer();
  await new Promise((ready, fail) => {
    listener.once('error', fail);
    listener.listen(0, '127.0.0.1', ready);
  });
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  return port;
}

function installFixture(directory, port, accounts) {
  writeFileSync(join(directory, 'server.cfg'), [
    'name=Disposable supervision test', 'host=127.0.0.1', `port=${port}`,
    'maxPlayers=2', 'persistCharacters=true', 'simulationGame=', 'garbageGame=',
  ].join('\n') + '\n');
  writeFileSync(join(directory, 'accounts.json'), JSON.stringify(accounts), { mode: 0o600 });
  // The child exits itself on a request for its generation. No PID is used to signal it.
  writeFileSync(join(directory, 'server.mjs'), `
    import { randomUUID } from 'node:crypto';
    import { appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
    import { join } from 'node:path';
    import { run as runDedicated } from ${JSON.stringify(serverModule)};
    export async function run(directory) {
      const app = await runDedicated(directory);
      const generation = randomUUID();
      const crash = join(directory, 'crash.request');
      const stop = join(directory, 'stop.request');
      const mailbox = setInterval(() => {
        if (existsSync(stop)) {
          clearInterval(mailbox);
          process.emit('SIGTERM');
        } else if (existsSync(crash) && readFileSync(crash, 'utf8') === generation) {
          unlinkSync(crash);
          process.exit(${crashCode});
        }
      }, 25);
      mailbox.unref();
      appendFileSync(join(directory, 'server-runs.jsonl'), JSON.stringify({ generation, pid: process.pid }) + '\\n');
      return app;
    }
  `);
}

function syntheticClient(directory, config, initialPose) {
  mkdirSync(directory);
  let pose = initialPose, seq = 0, command = 0;
  const client = { id: config.id, welcomes: [], corrections: 0, retries: 0 };
  const bridge = startBridge(directory, config, {
    onEvent(event) {
      if (event.type === 'welcome') client.welcomes.push(event);
      if (event.type === 'state') client.state = event;
      if (event.type === 'correction') client.corrections++;
      if (event.type === 'retry') {
        client.retries++;
        client.state = undefined;
        // Demonstrate that reconnect restores the server checkpoint instead of trusting this pose.
        pose = { ...pose, x: initialPose.x + 30 };
      }
    },
    onError(error) { client.error = error; },
  });
  const timer = setInterval(() => {
    try {
      const world = join(directory, 'world.txt');
      if (existsSync(world)) {
        const [format, nextCommand, verb, , x, y, z, yaw] = readFileSync(world, 'utf8').split('\n', 1)[0].split(' ');
        if (format === 'ZM2' && verb === 'place' && Number(nextCommand) > command) {
          command = Number(nextCommand);
          pose = { ...pose, x: Number(x), y: Number(y), z: Number(z), yaw: Number(yaw) };
          client.placedAt = seq + 1;
        }
      }
      writeFileSync(join(directory, 'actor.txt'), [
        'ZM2', ++seq, pose.level, pose.x, pose.y, pose.z, command, 0, pose.yaw,
      ].join(' ') + '\n');
    } catch (error) {
      client.error = error;
    }
  }, 60);
  client.move = (next) => { pose = next; };
  client.stop = () => {
    clearInterval(timer);
    bridge.stop();
  };
  return client;
}

function generations(directory) {
  const path = join(directory, 'server-runs.jsonl');
  if (!existsSync(path)) return [];
  // Ignore a final partial line if the reader catches a concurrent append.
  return readFileSync(path, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
}

export async function runSupervised({ signal } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'zonem-supervised-'));
  const clients = [];
  let child, exit, exited, failure, output = '';
  const deadline = performance.now() + 20000;
  async function waitFor(label, condition) {
    for (;;) {
      signal?.throwIfAborted();
      if (failure) throw failure;
      if (exited) throw Error(`Supervisor exited while waiting for ${label}.`);
      for (const client of clients) if (client.error) throw Error(`${client.id}: ${client.error.message}`);
      const result = condition();
      if (result) return result;
      if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}.`);
      await delay(30);
    }
  }
  async function stopSupervisor() {
    if (!child) return;
    if (!exited) writeFileSync(join(directory, 'stop.request'), '');
    const cancel = new AbortController();
    try {
      if (!(await Promise.race([exit.then(() => true), delay(6000, false, { signal: cancel.signal })]))) {
        child.kill('SIGKILL');
        await exit;
        throw Error('Supervisor did not exit after the disposable server was asked to stop.');
      }
    } finally {
      cancel.abort();
    }
  }

  try {
    const port = await loopbackPort();
    const accounts = Object.fromEntries(ids.map((id) => [id, randomBytes(32).toString('hex')]));
    installFixture(directory, port, accounts);
    child = spawn(process.execPath, [
      supervisor, '--directory', directory, '--max-restarts', '1', '--backoff-ms', '900', '--stop-timeout-ms', '3000',
    ], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const collect = (chunk) => { output = (output + chunk).slice(-12000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => { failure = error; });
    exit = new Promise((done) => child.once('close', (code, signal) => {
      exited = { code, signal };
      done(exited);
    }));

    const initial = await waitFor('the disposable dedicated server to start', () => generations(directory)[0]);
    for (const [slot, id] of ids.entries()) {
      clients.push(syntheticClient(join(directory, id), {
        host: '127.0.0.1', port, id, token: accounts[id], build: PLAYTEST, run: randomUUID(),
      }, cordonSpawn(slot)));
    }
    const sees = (client, id, position) =>
      samePosition(client.state?.players.find((player) => player.id === id), position);
    await waitFor('both authenticated clients to see the original spawns', () =>
      clients.every((client) => client.welcomes.length === 1 && client.state?.ack > client.placedAt &&
        clients.every((other) => sees(client, other.id, other.welcomes[0]?.spawn))));

    const positions = clients.map((client, index) => {
      const welcome = client.welcomes[0];
      assert.equal(welcome.id, client.id);
      assert.equal(welcome.restored, false);
      assert.match(welcome.characterId, /^[0-9a-f-]{36}$/);
      const pose = { ...coordinates(welcome.spawn), x: welcome.spawn.x + (index === 0 ? 0.75 : -0.75) };
      client.move(pose);
      return pose;
    });
    assert.notEqual(clients[0].welcomes[0].characterId, clients[1].welcomes[0].characterId);
    const seeAccepted = () => clients.every((client) =>
      clients.every((other, index) => sees(client, other.id, positions[index])));
    await waitFor('both clients to receive the accepted moves', seeAccepted);

    for (const [index, client] of clients.entries()) client.move({ ...positions[index], x: positions[index].x + 1000 });
    await waitFor('both impossible moves to be corrected', () =>
      clients.every((client) => client.corrections > 0) && seeAccepted());

    const db = new DatabaseSync(join(directory, 'data', 'world.sqlite'), { readOnly: true });
    try {
      const checkpoint = db.prepare('SELECT character_id, level, x, y, z, yaw FROM characters WHERE player = ?');
      await waitFor('both accepted positions to reach the SQLite checkpoint', () =>
        clients.every((client, index) => {
          const saved = checkpoint.get(client.id);
          return saved?.character_id === client.welcomes[0].characterId && samePosition(saved, positions[index]);
        }));
    } finally {
      db.close();
    }

    writeFileSync(join(directory, 'crash.request'), initial.generation, { flag: 'wx' });
    await waitFor('both existing client bridges to enter automatic retry', () =>
      clients.every((client) => client.retries > 0));
    const restarted = await waitFor('the supervisor to launch a new server process', () => generations(directory)[1]);
    assert.notEqual(restarted.generation, initial.generation);
    assert.match(output, new RegExp(`Server exited \\(${crashCode}\\). Restart 1 of 1`));
    await waitFor('automatic client reauthentication and restored positions', () =>
      clients.every((client) => client.welcomes.length >= 2) && seeAccepted());
    for (const [index, client] of clients.entries()) {
      assert.equal(client.welcomes.length, 2);
      const [first, second] = client.welcomes;
      assert.equal(second.id, client.id);
      assert.equal(second.worldId, first.worldId);
      assert.equal(second.characterId, first.characterId);
      assert.equal(second.restored, true);
      assert.deepEqual(coordinates(second.spawn), positions[index]);
    }

    await stopSupervisor();
    assert.deepEqual(exited, { code: 0, signal: null });
    assert.equal(generations(directory).length, 2);
    return { ok: true, restarts: 1, clients: ids, restored: ids.length, rejectedMoves: ids.length };
  } catch (error) {
    const state = clients.map(({ id, welcomes, corrections, retries, state }) => ({
      id, welcomes: welcomes.length, corrections, retries, ack: state?.ack, players: state?.players,
    }));
    throw Error(`${error.message}\n${JSON.stringify(state)}\n${output}`, { cause: error });
  } finally {
    try {
      for (const client of clients) client.stop();
    } finally {
      try {
        await stopSupervisor();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }
}

if (import.meta.main) {
  const [option, ...extra] = process.argv.slice(2);
  if (option) {
    console.log('Usage: node harness/supervised.mjs');
    if (option !== '--help' || extra.length) process.exitCode = 1;
  } else {
    const stop = new AbortController();
    const cancel = () => stop.abort(Error('Harness interrupted.'));
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try {
      console.log(JSON.stringify(await runSupervised({ signal: stop.signal })));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
}
