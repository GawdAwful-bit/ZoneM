import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { connect } from '../client/session.mjs';
import { provision } from '../dedicated/provision.mjs';
import { planMixedSoak, runMixedSoak } from '../harness/mixed-soak.mjs';
import { startNetworkProxy } from '../harness/network-proxy.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const cordon = 'l01_escape', garbage = 'l02_garbage';

async function makeFixture(t, { frames = true, totalPlayers = 8 } = {}) {
  const plan = planMixedSoak(totalPlayers);
  const dir = mkdtempSync(join(tmpdir(), 'zonem-mixed-test-'));
  let server, relay;
  const stops = [];
  t.after(async () => {
    for (const stop of stops) stop();
    await relay?.close();
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  copyFileSync(new URL('../dedicated/server.cfg.example', import.meta.url), join(dir, 'server.cfg'));
  const { local } = provision(dir, { name: 'Mixed soak fixture', bind: host, host, port: String(port), players: plan.players });
  const invite = (id) => JSON.parse(readFileSync(join(local, `player-${id}.json`), 'utf8'));
  const accounts = Object.fromEntries(plan.players.split(',').map((id) => [id, invite(id).token]));
  const privateRoot = join(local, '..', '..');
  const start = cordonSpawn(0);
  const zoneSimulation = {
    leave() {}, collect() { return []; },
    view(pose) {
      return [{ id: 'dog', x: pose.x, y: pose.y, z: pose.z + 2, yaw: 0, hp: 1,
        kind: 'm', section: 'dog_weak', model: 'monsters/dog/dog_brown', target: '-' }];
    },
  };
  const zones = { levels: [cordon, garbage], ensure: async () => zoneSimulation, simulation: zoneSimulation };
  const portals = { destination(pose, level) {
    if (pose.level !== level && Math.abs(pose.x - start.x) < 3) return { ...start, level };
  }, enteringChanger() { return false; } };
  server = await startServer({ host, port, playtest: true, persistCharacters: false, accounts, zones, portals,
    maxPlayers: plan.totalPlayers, transport: { cert: readFileSync(join(privateRoot, 'server-cert.pem')),
      key: readFileSync(join(privateRoot, 'server-key.pem')) } });
  relay = await startNetworkProxy({ targetPort: port, maxConnections: plan.totalPlayers, latencyMs: 8 });
  const humans = plan.humanIds.map((id) => {
    const client = { id, dir: join(dir, id), welcomes: 0 };
    mkdirSync(client.dir);
    writeFileSync(join(client.dir, 'test.flag'), '');
    let session, retry, seq = 0, reconnects = 0;
    function startClient() {
      session = connect({ ...invite(id), port: relay.port, build: PLAYTEST, run: `fixture-${id}` }, cordonSpawn(0),
        (frame) => {
          if (frame.type === 'welcome') { client.welcomes++; client.actor = frame.spawn; }
          if (frame.type === 'state') client.state = frame;
          if (frame.type === 'error') throw Error(`Fixture human rejected (${frame.code})`);
        }, (error) => {
          if (reconnects++) { client.exited = true; client.error = error; }
          else retry = setTimeout(startClient, 230);
        });
    }
    startClient();
    const timer = setInterval(() => {
      if (!frames || !client.state || !existsSync(join(client.dir, 'crowd-token.txt'))) return;
      const token = readFileSync(join(client.dir, 'crowd-token.txt'), 'utf8').trim();
      const rows = client.state.players.filter((player) => player.id !== id).map((player) => `p ${player.id} 1 1 1 1`);
      const next = ++seq;
      writeFileSync(join(client.dir, 'crowd-render.txt'), [`ZMC1 ${token} ${next} ${next * 3} ${next * 52} 0`,
        'dt 17 18 17', ...rows, 'END', ''].join('\n'));
    }, 52);
    stops.push(() => { clearInterval(timer); clearTimeout(retry); session.close(); });
    return client;
  });
  const startAt = Date.now();
  while (!humans.every((client) => client.state)) {
    if (Date.now() - startAt > 2000) throw Error(`Fixture humans did not join: ${humans.map((client) => client.error)}`);
    await sleep(20);
  }
  const output = join(dir, 'metrics.ndjson');
  return { plan, relay, server, humans, output, disposable: true, localInvites: local };
}

test('provisioning plan enforces the shared relay capacity and unique IDs', () => {
  const plan = planMixedSoak(32);
  assert.equal(plan.botIds.length, 30);
  assert.equal(plan.players.split(',').length, 32);
  assert.throws(() => planMixedSoak(7), /Total players/);
  assert.throws(() => planMixedSoak(33), /Total players/);
  assert.throws(() => planMixedSoak(8, ['soak-01', 'bravo']), /collide/);
  assert.throws(() => planMixedSoak(8, ['ALPHA', 'alpha']), /collide/);
});

test('real TLS relay carries both observers, paced bots, churn, outage and zone round trip', { timeout: 14000 }, async (t) => {
  const fixture = await makeFixture(t);
  const result = await runMixedSoak({ ...fixture, durationMs: 2300, joinSpacingMs: 25, sampleMs: 100,
    churnEveryMs: 500, dropAtMs: [1150], outageMs: 100, timeoutMs: 2500, zoneLevels: [garbage, cordon], p95Ms: 30 });
  assert.equal(result.drops, 1);
  assert.ok(result.churns >= 1);
  assert.equal(result.server.online, 8);
  assert.ok(result.bots.every((bot) => bot.moves > 1 && bot.scenes > 1 && bot.peakNpcRows === 1));
  assert.equal(result.bots[0].transfers, 2);
  assert.ok(result.humans.every((human) => human.welcomes === 2 && human.peakVisibleBots === 6 && human.frameTimes.p95MsUpper === 18));
  assert.deepEqual(fixture.server.getPlayers().map(({ id }) => id).sort(), ['alpha', 'bravo']);
  assert.ok(fixture.humans.every((client) => !existsSync(join(client.dir, 'crowd-token.txt'))));
  const text = readFileSync(fixture.output, 'utf8');
  const records = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(records.filter((row) => row.type === 'zone-end').map((row) => row.target), [garbage, cordon]);
  assert.equal(records.at(-1).type, 'summary');
  assert.equal(records.at(-1).after.server.online, 2);
  assert.ok(records.some((row) => row.type === 'sample' && row.humans.every((human) => human.visibleBots === 6)));
  assert.ok(!text.includes('caPem') && !text.includes('token') && !text.includes('CERTIFICATE'));
});

test('missing live frame telemetry times out and removes only the soak marker', { timeout: 6000 }, async (t) => {
  const fixture = await makeFixture(t, { frames: false });
  await assert.rejects(runMixedSoak({ ...fixture, durationMs: 600, timeoutMs: 500, dropAtMs: [] }), /renderer or network telemetry|frame timing/);
  assert.equal(fixture.server.stats().online, 2);
  assert.ok(fixture.humans.every((client) => existsSync(join(client.dir, 'test.flag')) && !existsSync(join(client.dir, 'crowd-token.txt'))));
  assert.match(readFileSync(fixture.output, 'utf8'), /"type":"failure"/);
});

test('a rejected bot is fatal and previously admitted bots are removed', { timeout: 6000 }, async (t) => {
  const fixture = await makeFixture(t);
  const file = join(fixture.localInvites, `player-${fixture.plan.botIds[2]}.json`);
  const invite = JSON.parse(readFileSync(file, 'utf8'));
  invite.token = '0'.repeat(64);
  writeFileSync(file, JSON.stringify(invite));
  await assert.rejects(runMixedSoak({ ...fixture, durationMs: 600, timeoutMs: 1500, dropAtMs: [] }), /soak-03.*AUTH/);
  assert.equal(fixture.server.stats().online, 2);
  assert.ok(fixture.humans.every((client) => !existsSync(join(client.dir, 'crowd-token.txt'))));
});

test('both observers and 30 moving bots fit the same bounded TLS relay', { timeout: 12000 }, async (t) => {
  const fixture = await makeFixture(t, { totalPlayers: 32 });
  const result = await runMixedSoak({ ...fixture, durationMs: 600, timeoutMs: 3000, joinSpacingMs: 25,
    churnEveryMs: 0, dropAtMs: [] });
  assert.equal(result.server.online, 32);
  assert.ok(result.humans.every((human) => human.visibleBots === 30 && human.movingBots === 30));
  assert.ok(result.bots.every((bot) => bot.welcomes === 1 && bot.scenes > 0));
  assert.equal(fixture.server.stats().online, 2);
});
