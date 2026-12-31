import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { exerciseDuplicate, observe } from '../harness/duplicate.mjs';
import { identityId } from '../src/identity.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

test('a distinct Bravo actor authenticates as Alpha for the denial and resumes Bravo through the stock bridge', { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zonem-duplicate-test-'));
  const clients = [];
  const timers = [];
  const control = new AbortController();
  const signal = AbortSignal.any([t.signal, control.signal]);
  let server;
  t.after(async () => {
    for (const timer of timers) clearInterval(timer);
    for (const client of clients) client.bridge.stop();
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { cert, key } = createCertificate('127.0.0.1');
  server = await startServer({
    host: '127.0.0.1', port: 0, transport: { cert, key }, playtest: true, profiles: true, maxPlayers: 2,
    accounts: { fixture: randomBytes(32).toString('hex') },
  });
  for (const name of ['Alpha', 'Bravo']) {
    const pair = generateKeyPairSync('ed25519');
    const id = identityId(pair.publicKey);
    const slot = clients.length;
    const mailbox = join(dir, name);
    mkdirSync(mailbox);
    const client = {
      id,
      config: { host: '127.0.0.1', port: server.port, caPem: cert, id, build: PLAYTEST,
        identity: { id, name, key: pair.privateKey }, run: randomUUID() },
    };
    let seq = 0;
    const pose = cordonSpawn(slot);
    const writeActor = () => {
      let command = 0;
      try { command = Number(readFileSync(join(mailbox, 'world.txt'), 'utf8').split(' ')[1]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const tmp = join(mailbox, 'actor.tmp');
      writeFileSync(tmp, ['ZM2', ++seq, pose.level, pose.x, pose.y, pose.z, command, 0, pose.yaw].join(' ') + '\n');
      renameSync(tmp, join(mailbox, 'actor.txt'));
    };
    writeActor();
    timers.push(setInterval(() => {
      try { writeActor(); } catch (error) { control.abort(error); }
    }, 35));
    client.reconnect = () => startBridge(mailbox, client.config, {
      onEvent: (message) => observe(client, message),
      onError: (error) => control.abort(error),
    });
    client.bridge = client.reconnect();
    clients.push(client);
  }
  while (!clients.every((c) => c.welcome && c.state?.ack && c.state.players.length === 2)) {
    await sleep(20, undefined, { signal });
  }
  const [alpha, bravo] = clients;
  const originalAlpha = alpha.welcome;
  const originalBravo = bravo.welcome;
  const originalBravoBridge = bravo.bridge;
  let probeCount = 0;
  const probe = (config, pose, ...handlers) => {
    probeCount++;
    assert.equal(config.identity.id, alpha.id);
    assert.equal(pose.x, cordonSpawn(1).x, 'The duplicate uses the independently started Bravo actor pose');
    return connect(config, pose, ...handlers);
  };
  const result = await exerciseDuplicate({ alpha, bravo, server, connect: probe, signal, checkActors: () => signal.throwIfAborted() });
  assert.equal(probeCount, 1);
  assert.deepEqual(result, {
    code: 'ALREADY_ONLINE', worldId: originalBravo.worldId, alpha: originalAlpha.characterId, bravo: originalBravo.characterId,
  });
  assert.equal(alpha.welcome, originalAlpha);
  assert.notEqual(bravo.bridge, originalBravoBridge);
  assert.equal(bravo.welcome.id, bravo.id);
  assert.equal(server.stats().peakPlayers, 2);
});
