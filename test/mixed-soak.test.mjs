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
import { run as runDedicated } from '../dedicated/server.mjs';
import { planMixedSoak, runMixedSoak } from '../harness/mixed-soak.mjs';
import { startNetworkProxy } from '../harness/network-proxy.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const cordon = 'l01_escape', garbage = 'l02_garbage';

async function makeFixture(t, { frames = true, totalPlayers = 8, dedicated = false, coldMs = 0 } = {}) {
  const plan = planMixedSoak(totalPlayers);
  const dir = mkdtempSync(join(tmpdir(), 'zonem-mixed-test-'));
  let server, relay, runtime;
  const stops = [];
  t.after(async () => {
    for (const stop of stops) stop();
    await relay?.close();
    if (runtime) await runtime.stop();
    else await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  copyFileSync(new URL('../dedicated/server.cfg.example', import.meta.url), join(dir, 'server.cfg'));
  const { local } = provision(dir, { name: 'Mixed soak fixture', bind: host, host, port: String(port), players: plan.players });
  const invite = (id) => JSON.parse(readFileSync(join(local, `player-${id}.json`), 'utf8'));
  const start = cordonSpawn(0);
  const zoneSimulation = {
    leave() {}, collect() { return []; },
    view(pose) {
      return [{ id: 'dog', x: pose.x, y: pose.y, z: pose.z + 2, yaw: 0, hp: 1,
        kind: 'm', section: 'dog_weak', model: 'monsters/dog/dog_brown', target: '-' }];
    },
  };
  const zones = { levels: [cordon, garbage], ensure: async level => { if(level===garbage && coldMs) await sleep(coldMs); return zoneSimulation; }, simulation: zoneSimulation };
  const portals = { destination(pose, level) {
    if (pose.level !== level && Math.abs(pose.x - start.x) < 3) return { ...start, level };
  }, enteringChanger() { return false; } };
  if (dedicated) {
    runtime = await runDedicated(dir, { simulation: zoneSimulation });
    server = runtime.server;
  } else {
    const accounts = Object.fromEntries(plan.players.split(',').map((id) => [id, invite(id).token]));
    const privateRoot = join(local, '..', '..');
    server = await startServer({ host, port, playtest: true, persistCharacters: false, accounts, zones, portals, adminItems:{},
      maxPlayers: plan.totalPlayers, transport: { cert: readFileSync(join(privateRoot, 'server-cert.pem')),
        key: readFileSync(join(privateRoot, 'server-key.pem')) } });
  }
  relay = await startNetworkProxy({ targetPort: port, maxConnections: plan.totalPlayers, latencyMs: 8 });
  const humans = plan.humanIds.map((id) => {
    const client = { id, dir: join(dir, id), welcomes: 0, retries: 0 };
    mkdirSync(client.dir);
    writeFileSync(join(client.dir, 'test.flag'), '');
    let session, retry, seq = 0, reconnects = 0, sceneSeq = 0, online = false;
    function startClient() {
      session = connect({ ...invite(id), port: relay.port, build: PLAYTEST, run: `fixture-${id}`, liveWorld: true }, cordonSpawn(0),
        (frame) => {
          if (frame.type === 'welcome') {
            client.welcomes++;
            client.welcome = frame;
            client.actor = frame.spawn;
            sceneSeq = reconnects = 0;
            online = true;
          }
          if (frame.type === 'state') client.state = frame;
          if (frame.type === 'scene') client.scene = frame;
          if (frame.type === 'playtest') {
            assert.equal(frame.god,true);
            assert.equal(frame.noclip,false);
            session.send({type:'playtestAck',request:frame.request,ok:true});
          }
          if (frame.type === 'error') throw Error(`Fixture human rejected (${frame.code})`);
        }, (error) => {
          client.retries++;
          online = false;
          if (++reconnects > 5) { client.exited = true; client.error = error; }
          else retry = setTimeout(startClient, 230);
        });
    }
    startClient();
    const timer = setInterval(() => {
      if (online) session.send({ type: 'scene', seq: ++sceneSeq, restored: true,
        inventory: { hp: 1, weapon: 'none', loaded: 0, reserve: 0 }, actions: [] });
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
  while (!humans.every((client) => client.state && client.scene)) {
    if (Date.now() - startAt > 2000) throw Error(`Fixture humans did not join: ${humans.map((client) => client.error)}`);
    await sleep(20);
  }
  const output = join(dir, 'metrics.ndjson');
  const restart = async ({ signal }, downtimeMs) => {
    await runtime.stop();
    await sleep(downtimeMs, undefined, { signal });
    runtime = await runDedicated(dir, { simulation: zoneSimulation });
    server = runtime.server;
    return server;
  };
  return { plan, relay, server, humans, output, disposable: true, localInvites: local, restart, currentServer: () => server };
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
  const fixture = await makeFixture(t,{coldMs:2400});
  const result = await runMixedSoak({ ...fixture, protectObservers:true, durationMs: 2300, joinSpacingMs: 25, sampleMs: 100,
    churnEveryMs: 500, dropAtMs: [1150], outageMs: 100, timeoutMs: 2500, zoneLevels: [garbage, cordon], p95Ms: 30 });
  assert.equal(result.drops, 1);
  assert.ok(result.churns >= 1);
  assert.equal(result.server.online, 8);
  assert.ok(result.bots.every((bot) => bot.moves > 1 && bot.scenes > 1 && bot.peakNpcRows === 1));
  assert.equal(result.protectedJoins,2);
  assert.ok(fixture.server.getPlayers().every(p=>p.god===true));
  assert.equal(result.bots[0].transfers, 2);
  assert.ok(result.humans.every((human) => human.welcomes === 2 && human.peakVisibleBots === 6 && human.frameTimes.p95MsUpper === 18));
  assert.deepEqual(fixture.server.getPlayers().map(({ id }) => id).sort(), ['alpha', 'bravo']);
  assert.ok(fixture.humans.every((client) => !existsSync(join(client.dir, 'crowd-token.txt'))));
  const text = readFileSync(fixture.output, 'utf8');
  const records = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(records.filter((row) => row.type === 'zone-end').map((row) => row.target), [garbage, cordon]);
  assert.ok(records.find(row=>row.type==='zone-end' && row.target===garbage).pings>=1);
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

test('dedicated restart restores existing TLS identities and fresh scenes and motion on the same relay', { timeout: 14000 }, async (t) => {
  const fixture = await makeFixture(t, { dedicated: true });
  const identities = fixture.humans.map(({ welcome }) => [welcome.worldId, welcome.characterId]);
  let calls = 0;
  // Recovery resets the churn deadline. Include the entire restart budget
  // and a subsequent 600 ms interval in the steady phase on slower runners.
  const result = await runMixedSoak({ ...fixture, durationMs: 6800, timeoutMs: 2500, joinSpacingMs: 25,
    churnEveryMs: 600, dropAtMs: [], restartAtMs: 550, restartTimeoutMs: 4500, maxHumanRetries: 4,
    restartServer: (options) => { calls++; return fixture.restart(options, 400); } });
  assert.equal(calls, 1);
  assert.equal(result.restarts, 1);
  assert.equal(result.serverEpoch, 1);
  assert.equal(result.server.online, 8);
  assert.ok(result.churns >= 1);
  assert.equal(fixture.server.stats().online, 0);
  assert.notEqual(fixture.server, fixture.currentServer());
  assert.equal(fixture.currentServer().stats().online, 2);
  assert.deepEqual(fixture.humans.map(({ welcome }) => [welcome.worldId, welcome.characterId]), identities);
  assert.ok(fixture.humans.every(({ welcomes, retries, welcome }) => welcomes === 2 && retries >= 2 && retries <= 4 && welcome.restored));
  const records = readFileSync(fixture.output, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const restarted = records.find((row) => row.type === 'restart-end');
  assert.ok(restarted.recoveryMs < 4500 && restarted.serverEpoch === 1);
  assert.ok(restarted.humans.every(({ movingBots, visibleBots, npcRows }) => movingBots === 6 && visibleBots === 6 && npcRows === 1));
  assert.ok(restarted.bots.every(({ welcomes, moves, scenes }) => welcomes === 2 && moves > 0 && scenes > 0));
  assert.equal(records.at(-1).after.server.online, 2);
});

test('two-hour schedule aborts an over-budget dedicated outage and cleans up telemetry', { timeout: 10000 }, async (t) => {
  const fixture = await makeFixture(t, { dedicated: true });
  let restartSignal;
  await assert.rejects(runMixedSoak({ ...fixture, durationMs: 2 * 60 * 60_000, timeoutMs: 2200, joinSpacingMs: 25,
    churnEveryMs: 0, dropAtMs: [], restartAtMs: 250, restartTimeoutMs: 4500, maxHumanRetries: 1,
    restartServer: (options) => { restartSignal = options.signal; return fixture.restart(options, 2000); } }), /retry budget/);
  assert.equal(restartSignal.aborted, true);
  assert.equal(fixture.server.stats().online, 0);
  assert.equal(fixture.currentServer(), fixture.server);
  assert.ok(fixture.humans.every(({ dir }) => !existsSync(join(dir, 'crowd-token.txt'))));
  const records = readFileSync(fixture.output, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(records[0].durationMs, 7_200_000);
  assert.equal(records.at(-1).type, 'failure');
  assert.ok(!records.some((row) => row.type === 'restart-end'));
});

test('a stalled restart callback is aborted at the total recovery deadline', { timeout: 6500 }, async (t) => {
  const fixture = await makeFixture(t, { dedicated: true });
  let restartSignal;
  await assert.rejects(runMixedSoak({ ...fixture, durationMs: 1000, timeoutMs: 2000, joinSpacingMs: 25,
    churnEveryMs: 0, dropAtMs: [], restartAtMs: 250, restartTimeoutMs: 500,
    restartServer: ({ signal }) => { restartSignal = signal; return sleep(4000, undefined, { signal }); } }),
  /Timed out recovering from planned restart/);
  assert.equal(restartSignal.aborted, true);
  assert.equal(fixture.server.stats().online, 2);
  assert.ok(fixture.humans.every(({ dir }) => !existsSync(join(dir, 'crowd-token.txt'))));
});

test('scheduled travel returns to the steady phase and can be repeated after an outage', {timeout:15000}, async t=>{
  const fixture=await makeFixture(t);
  const input={...fixture,durationMs:3000,joinSpacingMs:25,sampleMs:100,churnEveryMs:0,
    dropAtMs:[1400],outageMs:100,zoneLevels:[garbage,cordon]};
  await assert.rejects(runMixedSoak({...input,zoneAtMs:[1400]}),/distinct increasing/);
  const result=await runMixedSoak({...input,zoneAtMs:[350]});
  assert.equal(result.bots[0].transfers,4);
  const records=readFileSync(fixture.output,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(records.filter(r=>r.type==='zone-end'||r.type==='drop-start').map(r=>r.target??r.type),
    [garbage,cordon,'drop-start',garbage,cordon]);
  assert.equal(records.find(r=>r.type==='drop-start').phase,'steady');
});
