import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startBridge } from '../client/bridge.mjs';
import { createPopulation } from '../src/population.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const actorMs = 60, sceneMs = 165, populationMs = 240, pauseMs = 280;
const uplink = [24, 45, 17, 36], downlink = [42, 75, 23, 61, 29];
const bounds = { movementMs: 1300, sceneGapMs: 1300, recoveryMs: 4500 };
const normalize = (value) => Number(value.toFixed(4));
const distance = (a, b) => Math.abs(a - b);

function read(dir, name) {
  try { return readFileSync(join(dir, name), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}

function write(dir, name, text) {
  const file = join(dir, name);
  writeFileSync(file + '.tmp', text);
  renameSync(file + '.tmp', file);
}

async function impair(port, profile, fail) {
  const live = new Set();
  const wire = [];
  let serial = 0, holdUntil = 0, heldLines = 0, dropNext = false, omitted;
  let sceneRequests = 0, deliveredRequests = 0, deliveredScenes = 0, maxQueued = 0;
  const server = net.createServer((client) => {
    const id = ++serial;
    const upstream = net.createConnection({ host, port });
    const timers = new Set();
    const close = () => {
      for (const timer of timers) clearTimeout(timer);
      client.destroy();
      upstream.destroy();
      live.delete(close);
    };
    live.add(close);
    for (const socket of [client, upstream]) {
      socket.setEncoding('utf8');
      socket.setNoDelay(true);
      socket.once('close', close);
      socket.on('error', (error) => {
        if (!['ECONNRESET', 'EPIPE'].includes(error.code)) fail(error);
        close();
      });
    }
    const lane = (source, destination, delays, down) => {
      let text = '', count = 0, timer;
      const queue = [];
      function pump() {
        if (timer || !queue.length || destination.destroyed) return;
        const item = queue[0];
        timer = setTimeout(() => {
          timers.delete(timer);
          timer = undefined;
          if (performance.now() >= Math.max(item.due, holdUntil)) {
            queue.shift();
            destination.write(item.line);
            if (item.scene) {
              if (down) deliveredScenes++;
              else deliveredRequests++;
            }
          }
          pump();
        }, Math.max(0, Math.ceil(Math.max(item.due, holdUntil) - performance.now())));
      }
      source.on('data', (chunk) => {
        try {
          text += chunk;
          if (text.length > 1024 * 1024) throw Error('Unbounded proxy input');
          let pos;
          while ((pos = text.indexOf('\n')) !== -1) {
            const line = text.slice(0, pos + 1);
            text = text.slice(pos + 1);
            const frame = JSON.parse(line);
            const at = performance.now();
            if (!down && frame.type === 'join') wire.push({ id, type: 'join', compact: frame.npcDelta });
            if (!down && frame.type === 'scene') sceneRequests++;
            if (down && frame.type === 'scene') {
              const delta = frame.npcDelta;
              wire.push({ id, type: 'scene', rev: frame.npcRev, full: !!frame.rows,
                refs: delta?.filter(Number.isInteger).length ?? 0,
                poses: delta?.filter(Array.isArray).length ?? 0,
                rows: delta?.filter((part) => part && !Array.isArray(part) && typeof part === 'object').length ?? 0 });
              // Revision 31, 61, etc. repair the baseline. Drop only when the next reply needs this delta.
              if (dropNext && delta && frame.npcRev % 30 !== 0) {
                dropNext = false;
                omitted = { id, rev: frame.npcRev, at };
                continue;
              }
            }
            if (at < holdUntil) heldLines++;
            if (queue.length >= 256) throw Error('Unbounded proxy queue');
            queue.push({ line, scene: frame.type === 'scene', due: at + (profile === 'clean' ? 0 : delays[count++ % delays.length]) });
            maxQueued = Math.max(maxQueued, queue.length);
            pump();
          }
        } catch (error) { fail(error); close(); }
      });
    };
    lane(client, upstream, uplink, false);
    lane(upstream, client, downlink, true);
  });
  server.on('error', fail);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => { server.off('error', reject); resolve(); });
  });
  return { port: server.address().port, wire, pause() { holdUntil = performance.now() + pauseMs; },
    held: () => heldLines, omit() { dropNext = true; }, omitted: () => omitted,
    diagnostics() {
      const scenes = wire.filter(row => row.type === 'scene');
      return { connections: serial, joins: wire.length - scenes.length, sceneRequests, deliveredRequests, deliveredScenes, maxQueued,
        replies: scenes.length, fullFrames: scenes.filter(row => row.full).length,
        poseFrames: scenes.filter(row => row.poses > 0).length, referenceFrames: scenes.filter(row => row.refs > 0).length,
        lastRevision: scenes.at(-1)?.rev ?? null };
    },
    async close() {
      for (const close of live) close();
      await new Promise((resolve) => server.close(resolve));
    } };
}

function mailbox(root, id, port, token, fail, onEvent) {
  const dir = join(root, id);
  mkdirSync(dir);
  const issued = new Map();
  const spawn = cordonSpawn(0);
  let x = spawn.x, goal, y = spawn.y, z = spawn.z, yaw = spawn.yaw, command = 0, actor = 0, native = 0;
  let nextScene = 0, sceneKey, welcome = 0, retries = 0, state, lastScene;
  let actorReads = 0, nativeReads = 0, sceneReplies = 0, maxWriteMs = 0;
  let placedX, movementSteps = 0;
  function writeSample(name, text) {
    const start = performance.now();
    write(dir, name, text);
    maxWriteMs = Math.max(maxWriteMs, performance.now() - start);
  }
  const packet = (now) => {
    const [, seq, verb, , px, py, pz, pyaw] = read(dir, 'world.txt').split(/\s+/);
    if (verb === 'place' && +seq > command) {
      [x, y, z, yaw] = [px, py, pz, pyaw].map(Number);
      command = +seq;
      placedX = x;
    } else if (goal !== undefined && x !== goal) {
      x = normalize(x + Math.max(-0.12, Math.min(0.12, goal - x)));
      movementSteps++;
    }
    if (!issued.has(x)) issued.set(x, now);
    writeSample('actor.txt', `ZM2 ${++actor} ${spawn.level} ${x} ${y} ${z} ${command} 0 ${yaw}\n`);
  };
  packet(performance.now());
  const bridge = startBridge(dir, { host, port, id, token, build: PLAYTEST, run: `timing-${id}` }, {
    onError: fail,
    onEvent(frame) {
      if (frame.type === 'welcome') { welcome++; lastScene = undefined; }
      if (frame.type === 'retry') { retries++; lastScene = undefined; }
      if (frame.type === 'state') state = frame;
      if (frame.type === 'actor') actorReads++;
      if (frame.type === 'native') nativeReads++;
      if (frame.type === 'scene') { sceneReplies++; lastScene = frame; }
      if (frame.type === 'correction') fail(Error(`${id} was corrected during valid movement`));
      onEvent?.(frame);
    },
  });
  let nextActor = 0;
  const timer = setInterval(() => {
    try {
      const now = performance.now();
      if (now >= nextActor) { packet(now); nextActor = now + actorMs; }
      const key = read(dir, 'scene.txt').split(' ')[0];
      if (!/^[a-f0-9-]{36}$/.test(key)) return;
      if (key !== sceneKey) { sceneKey = key; nextScene = now; }
      if (now < nextScene) return;
      writeSample('native.txt', `${key} ${++native} 1 wpn_pm 8 24 1 0 24 0\nEND\n`);
      nextScene = now + sceneMs;
    } catch (error) { fail(error); }
  }, 5);
  return { dir, issued, moveTo(target) { goal = normalize(target); }, get x() { return x; },
    get welcomes() { return welcome; }, get retries() { return retries; }, get rows() { return lastScene?.rows; },
    get players() { return state?.players ?? []; }, close() { clearInterval(timer); bridge.stop(); },
    diagnostics() {
      return { actorWrites: actor, actorReads, nativeWrites: native, nativeReads, welcomes: welcome, retries,
        hasSceneHeader: Boolean(sceneKey), sceneReplies, sceneRows: lastScene?.rows?.length ?? null,
        stateTick: state?.tick ?? null, placedX: placedX ?? null, x, goalX: goal ?? null, movementSteps,
        maxWriteMs: Math.round(maxWriteMs) };
    } };
}

function readRows(dir) {
  return read(dir, 'scene.txt').split('\n').filter((line) => line.startsWith('n '))
    .map((line) => { const [, id, x, , , , hp, , section] = line.split(' '); return { id, x: +x, hp: +hp, section }; });
}

export async function runNetworkTiming({ profile = 'impaired' } = {}) {
  if (!['clean', 'impaired'].includes(profile)) throw Error('Use a clean or impaired profile');
  const root = mkdtempSync(join(tmpdir(), 'zonem-network-timing-'));
  const origin = cordonSpawn(0);
  const accounts = Object.fromEntries(['alpha', 'bravo'].map((id) => [id, randomBytes(32).toString('hex')]));
  const population = createPopulation();
  const sampleTimes = new Map(), npcAges = [], movementAges = [], sceneGaps = [];
  const seenNpc = new Set(), seenMove = new Set();
  let server, proxy, alpha, bravo, timer, failure, lastSceneAt, seq = 0, final = false;
  let lastPopulationAt, maxPopulationGapMs = 0, maxTickLateMs = 0;
  const loop = monitorEventLoopDelay({ resolution: 20 });
  const fail = (error) => { failure ??= error; };
  const report = { profile, actorMs, sceneMs, populationMs, bounds,
    ...(profile === 'impaired' && { link: { uplinkMs: uplink, downlinkMs: downlink, pauseMs } }) };
  function sample() {
    const now = performance.now();
    if (lastPopulationAt !== undefined) maxPopulationGapMs = Math.max(maxPopulationGapMs, now - lastPopulationAt);
    lastPopulationAt = now;
    seq++;
    const x = normalize(origin.x + (final ? 3.8 : (seq % 50) * 0.15));
    if (!sampleTimes.has(x)) sampleTimes.set(x, performance.now());
    const human = `n stalker ${x} ${origin.y} ${origin.z + 3} 0 ${final ? '0.75' : '1'} s sim_default_stalker_2 actors/stalker_neutral/stalker_neutral_2 -`;
    const animal = `n ${final ? 'flesh' : 'dog'} ${origin.x} ${origin.y} ${origin.z + 5} 0 1 m ` +
      (final ? 'flesh_normal monsters/flesh/flesh -' : 'dog_weak monsters/dog/dog_brown -');
    assert.ok(population.ingest(`${seq}\n${human}\n${animal}\nEND\n`, performance.now()));
  }
  async function until(label, predicate, limit = 3000) {
    const start = performance.now();
    let lastPoll = start, maxPollGapMs = 0;
    for (;;) {
      if (failure) throw failure;
      if (predicate()) return Math.round(performance.now() - start);
      const now = performance.now();
      maxPollGapMs = Math.max(maxPollGapMs, now - lastPoll);
      lastPoll = now;
      if (now - start >= limit) {
        const stats = server?.stats();
        const diagnostics = { profile, elapsedMs: Math.round(now - start), limitMs: limit,
          eventLoopMaxMs: Math.round(loop.max / 1e6), maxPollGapMs: Math.round(maxPollGapMs),
          population: { samples: seq, maxGapMs: Math.round(maxPopulationGapMs) },
          server: stats && { ticks: stats.tick, online: stats.online, rejected: stats.rejected, skipped: stats.skipped,
            maxTickMs: Math.round(stats.maxTickMs), maxTickLateMs: Math.round(maxTickLateMs) },
          relay: proxy?.diagnostics(), alpha: alpha?.diagnostics(), bravo: bravo?.diagnostics() };
        throw Error(`Timed out at ${label}. ${JSON.stringify(diagnostics)}`);
      }
      await sleep(10);
    }
  }
  const atPeer = (observer, id, x) => observer.players.some((row) => row.id === id && distance(row.x, x) < 0.001);
  const appearsInWorld = (observer, id, x) => read(observer.dir, 'world.txt').split('\n').some((line) => {
    const [who, value] = line.split(' ');
    return who === id && distance(+value, x) < 0.001;
  });
  try {
    loop.enable();
    sample();
    timer = setInterval(() => { try { sample(); } catch (error) { fail(error); } }, populationMs);
    server = await startServer({ host, port: 0, accounts, playtest: true, persistCharacters: false,
      onTickPhases: ({ lateMs }) => { maxTickLateMs = Math.max(maxTickLateMs, lateMs); },
      simulation: { view: population.view, collect: () => [], leave() {} } });
    proxy = await impair(server.port, profile, fail);
    alpha = mailbox(root, 'alpha', proxy.port, accounts.alpha, fail, (frame) => {
      if (frame.type === 'retry' || frame.type === 'welcome') lastSceneAt = undefined;
      if (frame.type !== 'scene') return;
      const now = performance.now();
      if (lastSceneAt !== undefined) sceneGaps.push(now - lastSceneAt);
      lastSceneAt = now;
      const x = frame.rows.find((row) => row.id === 'stalker')?.x;
      if (!seenNpc.has(x) && sampleTimes.has(x)) {
        seenNpc.add(x);
        npcAges.push(now - sampleTimes.get(x));
      }
    });
    bravo = mailbox(root, 'bravo', server.port, accounts.bravo, fail, (frame) => {
      if (frame.type !== 'state') return;
      const x = frame.players.find((row) => row.id === 'alpha')?.x;
      if (!seenMove.has(x) && alpha.issued.has(x)) {
        seenMove.add(x);
        movementAges.push(performance.now() - alpha.issued.get(x));
      }
    });
    await until('initial compact movement and scene', () => alpha.rows?.length === 2 && bravo.rows?.length === 2 &&
      proxy.wire.some((row) => row.poses > 0) && proxy.wire.some((row) => row.refs > 0));
    // The direct peer can be admitted before the relayed peer. Measure the
    // same walk from Alpha's actual placed position in either admission order.
    const startX = alpha.x;
    const marker = normalize(startX + 1.8), secondMarker = normalize(marker + 0.84);
    report.course = { startX, marker, secondMarker };
    alpha.moveTo(marker);
    await until('first movement samples', () => alpha.x >= startX + 0.4);
    if (profile === 'impaired') proxy.pause();
    report.initialMovementConvergenceMs = await until('first marker in observer state and mailbox', () =>
      atPeer(bravo, 'alpha', marker) && appearsInWorld(bravo, 'alpha', marker));

    if (profile === 'impaired') {
      assert.ok(proxy.held() > 0, 'Pause must hold traffic');
      proxy.omit();
      await until('omitted compact revision and rebuilt baseline', () =>
        proxy.omitted() && alpha.welcomes === 2 && alpha.rows?.some((row) => row.id === 'dog'), bounds.recoveryMs);
      const missing = proxy.omitted();
      report.omittedRevision = missing.rev;
      report.recoveryMs = Math.round(performance.now() - missing.at);
      assert.ok(proxy.wire.some((row) => row.id === missing.id && row.rev === missing.rev + 1 && !row.full));
    }
    final = true;
    sample();
    alpha.moveTo(secondMarker);
    const expected = { id: 'stalker', x: normalize(origin.x + 3.8), hp: 0.75, section: 'sim_default_stalker_2' };
    function hasFinal(list) {
      return list?.length === 2 && list.some((row) => row.id === 'flesh') &&
        list.some((row) => Object.entries(expected).every(([field, value]) => row[field] === value));
    }
    report.finalConvergenceMs = await until('final motion and NPC state in both bridge mailboxes', () =>
      atPeer(bravo, 'alpha', secondMarker) && appearsInWorld(bravo, 'alpha', secondMarker) &&
      atPeer(alpha, 'alpha', secondMarker) && [alpha, bravo].every((peer) => hasFinal(peer.rows) && hasFinal(readRows(peer.dir))));
    const joins = proxy.wire.filter((row) => row.type === 'join');
    const baselines = proxy.wire.filter((row) => row.type === 'scene' && row.rev === 1 && row.full);
    assert.deepEqual(joins.map((row) => row.compact), profile === 'impaired' ? [1, 1] : [1]);
    assert.deepEqual(baselines.map(({ id }) => id), joins.map(({ id }) => id));
    assert.equal(alpha.retries, profile === 'impaired' ? 1 : 0);
    assert.equal(bravo.retries, 0);
    assert.equal(server.stats().rejected, 0);
    report.welcomes = alpha.welcomes;
    report.retries = alpha.retries;
    report.baselines = baselines.length;
    report.heldLines = proxy.held();
    report.compact = { referenceFrames: proxy.wire.filter((row) => row.refs > 0).length,
      poseFrames: proxy.wire.filter((row) => row.poses > 0).length,
      fullRowDeltaFrames: proxy.wire.filter((row) => row.rows > 0).length };
    assert.ok(report.compact.fullRowDeltaFrames > 0, 'Entity replacement must be exercised in a compact scene');
    const timing = (samples) => {
      assert.ok(samples.length >= 3, 'Not enough timing samples');
      const sorted = [...samples].sort((a, b) => a - b);
      return { samples: sorted.length, p95Ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
        maxMs: Math.round(sorted.at(-1)) };
    };
    report.movement = timing(movementAges);
    report.npc = timing(npcAges);
    report.sceneGap = timing(sceneGaps);
    assert.ok(report.movement.maxMs <= bounds.movementMs && report.npc.maxMs <= bounds.movementMs &&
      report.sceneGap.maxMs <= bounds.sceneGapMs && (report.recoveryMs ?? 0) <= bounds.recoveryMs,
    `Timing budget exceeded: ${JSON.stringify(report)}`);
    return report;
  } finally {
    loop.disable();
    clearInterval(timer);
    try { alpha?.close(); bravo?.close(); }
    finally {
      try { await proxy?.close(); }
      finally {
        try { await server?.close(); }
        finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
      }
    }
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { profile: { type: 'string' } } });
    console.log(JSON.stringify(await runNetworkTiming(values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
