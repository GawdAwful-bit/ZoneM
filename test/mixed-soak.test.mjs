import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { connect } from '../client/session.mjs';
import { provision } from '../dedicated/provision.mjs';
import { run as runDedicated } from '../dedicated/server.mjs';
import { readCrowdFrame } from '../harness/crowd.mjs';
import { analyzeMixedCrowdHealth } from '../harness/mixed-crowd-health.mjs';
import { planMixedSoak, runMixedSoak } from '../harness/mixed-soak.mjs';
import { startNetworkProxy } from '../harness/network-proxy.mjs';
import { decoder, snapshot } from '../src/replication.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, indexWorld, PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const cordon = 'l01_escape', garbage = 'l02_garbage';

async function makeFixture(t, { frames = true, totalPlayers = 8, dedicated = false, coldMs = 0,
  allow48Connections = false, shaping = { latencyMs: 8 }, renderReadback = false } = {}) {
  const plan = planMixedSoak(totalPlayers, undefined, { allow48Connections });
  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, 'zonem-mixed-test-'));
  let server, relay, runtime;
  const stops = [];
  t.after(async () => {
    for (const stop of stops) stop();
    await relay?.close();
    if (runtime) await runtime.stop();
    else await server?.close();
    assert.equal(dirname(realpathSync(dir)), temp);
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
  relay = await startNetworkProxy({ targetPort: port, ...shaping, ...plan.relayOptions });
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
      const peers = client.state.players.filter((player) => player.id !== id);
      const rows = peers.map((player) => `p ${player.id} 1 1 1 1`);
      const next = ++seq;
      if (renderReadback) {
        client.actor = { ...client.actor, seq: next };
        client.render = { seq: next, objects: peers.map(({ id, x, y, z }) => ({ id, x, y, z })) };
      }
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
  assert.deepEqual(plan.relayOptions, { maxConnections: 32 });
  assert.throws(() => planMixedSoak(7), /Total players/);
  assert.throws(() => planMixedSoak(33), /Total players/);
  assert.throws(() => planMixedSoak(48), /Total players for the shared loopback relay must be an integer from 8 to 32/);
  const extended = planMixedSoak(48, undefined, { allow48Connections: true });
  assert.deepEqual(extended.relayOptions, { maxConnections: 48, allow48Connections: true });
  assert.equal(extended.botIds.length, 46);
  assert.equal(extended.players.split(',').length, 48);
  for (const n of [8, 32, 33, 47, 49]) {
    assert.throws(() => planMixedSoak(n, undefined, { allow48Connections: true }), /exactly 48/);
  }
  assert.throws(() => planMixedSoak(48, undefined, { allow48Connections: 'true' }), /must be a boolean/);
  assert.throws(() => planMixedSoak(8, ['soak-01', 'bravo']), /collide/);
  assert.throws(() => planMixedSoak(8, ['ALPHA', 'alpha']), /collide/);
});

test('the shared relay requires exact capacity and an explicit opt-in before creating a listener', async () => {
  const url = new URL('../harness/network-proxy.mjs?mixed-soak-capacity-test', import.meta.url).href;
  const stub = `export function createServer() { throw Error('fixture listener constructor'); }
    export function createConnection() { throw Error('fixture outbound connection'); }`;
  let intercepted = false;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === url && specifier === 'node:net') {
      intercepted = true;
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  let probe;
  try { ({ startNetworkProxy: probe } = await import(url)); }
  finally { hooks.deregister(); }
  assert.ok(intercepted, 'the probe must use only the inert socket fixture');
  await assert.rejects(probe({ targetPort: 25478, maxConnections: 32 }), /fixture listener constructor/);
  await assert.rejects(probe({ targetPort: 25478, maxConnections: 48 }), /Connection limit must be an integer from 1 to 32/);
  await assert.rejects(probe({ targetPort: 25478, maxConnections: 48, allow48Connections: true }), /fixture listener constructor/);
  for (const n of [8, 33, 47, 49]) {
    await assert.rejects(probe({ targetPort: 25478, maxConnections: n, allow48Connections: true }), /exactly 48/);
  }
  await assert.rejects(probe({ targetPort: 25478, maxConnections: 48, allow48Connections: 'true' }), /must be a boolean/);
});

test('48 co-located poses fit the 47-other-player snapshot and crowd telemetry caps', () => {
  const observers = ['alpha', 'bravo'];
  const bots = Array.from({ length: 46 }, (_, i) => `soak-${String(i + 1).padStart(2, '0')}`);
  const players = [...observers, ...bots].map((id, i) => ({ pose: { id, level: cordon, x: i, y: 0, z: 0 } }));
  const visible = indexWorld(players);
  const token = '1'.repeat(32);
  for (const { pose } of players.slice(0, 2)) {
    const session = { delta: true, ack: 0 };
    const decode = decoder(cordon);
    const initial = decode(snapshot(session, 1, visible(pose)));
    assert.equal(initial.players.length, 48);
    const peers = initial.players.filter(row => row.id !== pose.id).map(row => row.id);
    assert.equal(peers.length, 47);
    assert.equal(peers.filter(id => bots.includes(id)).length, 46);
    assert.ok(peers.includes(observers.find(id => id !== pose.id)));
    const rows = peers.map(id => `p ${id} 1 1 1 1`);
    const telemetry = readCrowdFrame([`ZMC1 ${token} 1 3 200 0`, 'dt 17 18 17', ...rows, 'END', ''].join('\n'), token);
    assert.equal(telemetry.peers.filter(row => row.visible).length, 47);

    const moved = players.map(player => player.pose.id === bots[0]
      ? { pose: { ...player.pose, x: player.pose.x + 0.05 } } : player);
    const update = snapshot(session, 2, indexWorld(moved)(pose));
    assert.equal(update.type, 'delta');
    const after = decode(update);
    assert.equal(after.players.length, 48);
    assert.equal(after.players.find(row => row.id === bots[0]).x, 2.05);
  }
  const extra = { pose: { id: 'extra', level: cordon, x: 55, y: 0, z: 0 } };
  const capped = indexWorld([...players, extra])(players[0].pose);
  assert.equal(capped.length, 48);
  assert.ok(!capped.some(row => row.id === extra.pose.id));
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
  assert.equal(result.contactSidecar, undefined);
  assert.equal(existsSync(join(dirname(fixture.output), 'mixed-contacts.ndjson')), false);
});

test('48 opted-in TLS clients refill the relay and capture both contact views through churn and an outage', { timeout: 24000 }, async (t) => {
  const fixture = await makeFixture(t, { totalPlayers: 48, allow48Connections: true, renderReadback: true,
    shaping: { latencyMs: 60, bytesPerSecond: 128 * 1024 } });
  await assert.rejects(runMixedSoak({ ...fixture, relay: { ...fixture.relay, maxConnections: 32 } }), /requires the explicitly configured 48/);
  await assert.rejects(runMixedSoak({ ...fixture, contactOutput: fixture.output }), /distinct sibling/);
  const occupied = join(dirname(fixture.output), 'occupied.ndjson');
  writeFileSync(occupied, 'preserve existing file');
  await assert.rejects(runMixedSoak({ ...fixture, contactOutput: occupied }), /already exists/);
  assert.equal(readFileSync(occupied, 'utf8'), 'preserve existing file');
  assert.equal(existsSync(fixture.output), false);
  const contactOutput = join(dirname(fixture.output), 'mixed-contacts.ndjson');
  const result = await runMixedSoak({ ...fixture, contactOutput, durationMs: 2400, timeoutMs: 4000, joinSpacingMs: 30,
    churnEveryMs: 500, dropAtMs: [1300], outageMs: 150, sampleMs: 100, p95Ms: 30 });
  assert.equal(result.server.online, 48);
  assert.equal(result.drops, 1);
  assert.ok(result.churns >= 1);
  assert.ok(result.humans.every(human => human.welcomes === 2 && human.visibleBots === 46 &&
    human.movingBots === 46 && human.visibleCohortPeers === 47));
  assert.ok(result.bots.every(bot => bot.welcomes >= 2 && bot.moves > 0 && bot.scenes > 0));
  assert.equal(fixture.server.stats().online, 2);
  assert.ok(fixture.humans.every(client => !existsSync(join(client.dir, 'crowd-token.txt'))));
  const records = readFileSync(fixture.output, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(records.some(row => row.type === 'drop-end' && row.server.online === 48));
  assert.equal(records.at(-1).after.server.online, 2);
  const content = readFileSync(contactOutput, 'utf8');
  const rows = content.trim().split('\n').map(line => JSON.parse(line));
  const samples = new Set(records.filter(row => row.type === 'sample').map(row => row.elapsedMs));
  assert.ok(rows.every(row => samples.has(row.elapsedMs) && row.peers.length === 47));
  for (const observer of fixture.plan.humanIds) {
    for (const welcome of [1, 2]) assert.ok(rows.some(row => row.observer === observer && row.welcome === welcome &&
      row.peers.some(peer => peer.renderMoved === true)));
  }
  assert.deepEqual(result.contactSidecar, { rows: rows.length, bytes: Buffer.byteLength(content), capped: false });
  assert.doesNotMatch(content, /"token"|"caPem"|"x"|"y"|"z"/);
  const analyzed = await analyzeMixedCrowdHealth(fixture.output, { contacts: contactOutput });
  assert.equal(analyzed.contactEvidence.coverage, 'sampled-both-observers');
  assert.ok(Object.values(analyzed.contactEvidence.observers).every(observer => observer.freshTransformFrames > 1));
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

test('a stalled restart callback is aborted at the total recovery deadline', { timeout: 25000 }, async (t) => {
  const fixture = await makeFixture(t, { dedicated: true });
  const restartTimeoutMs = 500;
  let callbackCalls = 0, callbackAborts = 0;
  await assert.rejects(runMixedSoak({ ...fixture, durationMs: 1000, timeoutMs: 4000, joinSpacingMs: 25,
    churnEveryMs: 0, dropAtMs: [], restartAtMs: 250, restartTimeoutMs, signal: t.signal,
    async restartServer({ signal }) {
      callbackCalls++;
      assert.equal(signal.aborted, false);
      await once(signal, 'abort', { signal: AbortSignal.timeout(4000) });
      callbackAborts++;
    } }), { message: 'Timed out recovering from planned restart' });
  assert.equal(callbackCalls, 1);
  assert.equal(callbackAborts, 1);
  assert.equal(fixture.server.stats().online, 2);
  assert.ok(fixture.humans.every(({ dir }) => !existsSync(join(dir, 'crowd-token.txt'))));
  const records = readFileSync(fixture.output, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const transitions = records.filter(({ type }) => ['steady-start', 'restart-start', 'restart-end', 'failure'].includes(type));
  assert.deepEqual(transitions.map(({ type }) => type), ['steady-start', 'restart-start', 'failure']);
  assert.equal(transitions[1].timeoutMs, restartTimeoutMs);
  assert.equal(transitions[1].server.online, 8);
  assert.ok(transitions[2].elapsedMs - transitions[1].elapsedMs >= restartTimeoutMs - 25);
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
