#!/usr/bin/env node
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { createPopulation, populationLevel } from '../src/population.mjs';
import { decoder } from '../src/replication.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const inbox = 'population-out.txt';
const frameLimit = 128 * 1024;
const writeLimit = 16 * 1024;
const idleInventory = { hp: 1, weapon: '-', loaded: 0, reserve: 0 };
const latencyBuckets = [1, 2, 5, 10, 20, 50, 100, 250, 500, 1000, 2000, 5000, Infinity];
const usage = 'Usage: node harness/population-load.mjs (--mailbox DIR | --snapshot FILE) ' +
  '[--clients N] [--seconds N] [--scenario hotspot|distributed] [--spread M] [--hz N] ' +
  '[--churn-ms N] [--offline-ms N] [--sample-ms N] [--timeout-ms N] [--min-npc-clients N]';

const numericOptions = {
  clients: [16, 1, 512], seconds: [10, 0.5, 604800], spread: [36, 2, 250], hz: [4, 1, 18],
  'churn-ms': [0, 0, 600000], 'offline-ms': [150, 100, 5000], 'sample-ms': [2000, 100, 60000],
  'timeout-ms': [8000, 500, 30000], 'min-npc-clients': [1, 1, 512],
};

function parseOptions(args) {
  const options = Object.fromEntries(Object.entries(numericOptions).map(([key, [defaultValue]]) => [key, defaultValue]));
  options.scenario = 'hotspot';
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if (!flag.startsWith('--') || !value || value.startsWith('--')) throw Error(`Unknown or incomplete option ${flag}`);
    const key = flag.slice(2);
    if (key === 'mailbox' || key === 'snapshot') options[key] = resolve(value);
    else if (key === 'scenario' && ['hotspot', 'distributed'].includes(value)) options.scenario = value;
    else if (Object.hasOwn(numericOptions, key)) {
      const [, min, max] = numericOptions[key];
      const n = Number(value);
      if (!Number.isFinite(n) || n < min || n > max || (key !== 'seconds' && !Number.isInteger(n)))
        throw Error(`--${key} must be ${key === 'seconds' ? 'a number' : 'an integer'} from ${min} to ${max}`);
      options[key] = n;
    } else throw Error(`Unknown or invalid option ${flag}`);
  }
  if (Boolean(options.mailbox) === Boolean(options.snapshot)) throw Error('Supply exactly one of --mailbox or --snapshot');
  if (options['min-npc-clients'] > options.clients) throw Error('--min-npc-clients cannot exceed --clients');
  if (options['churn-ms'] && options['churn-ms'] < 100) throw Error('--churn-ms must be zero or at least 100');
  return options;
}

function processSample() {
  const { rss, heapUsed } = process.memoryUsage();
  const { user, system } = process.cpuUsage();
  return { rssBytes: rss, heapUsedBytes: heapUsed, cpuUserUs: user, cpuSystemUs: system };
}

function cpuPercent(current, previous, elapsedMs) {
  const us = current.cpuUserUs + current.cpuSystemUs - previous.cpuUserUs - previous.cpuSystemUs;
  return Number((us / Math.max(1, elapsedMs) / 10).toFixed(2));
}

async function childMain() {
  let server, link, scratch, refreshTimer, watchTimer, closing;
  let sourceSeen = false, sourceStaleEvents = 0, sourceError;
  const online = new Set();
  let waitingForDeparture;

  function departed(id) {
    if (process.connected) process.send({ type: 'departed', id });
  }

  function audit({ type, id }) {
    if (type === 'join') online.add(id);
    if (type !== 'leave') return;
    online.delete(id);
    if (waitingForDeparture === id) {
      waitingForDeparture = undefined;
      departed(id);
    }
  }

  function close() {
    return (closing ??= (async () => {
      clearInterval(refreshTimer);
      clearInterval(watchTimer);
      link?.close();
      try {
        await server?.close();
      } finally {
        if (scratch) rmSync(scratch, { recursive: true, force: true });
      }
    })());
  }
  process.once('disconnect', () => close().catch(() => {}));

  async function start(options, accounts) {
    const { connectSimulation } = await import('../src/simulation.mjs');
    const { startServer } = await import('../src/server.mjs');
    if (!process.connected) return;
    let dir = options.mailbox;
    if (options.snapshot) {
      const text = readFileSync(options.snapshot, 'utf8');
      if (!createPopulation().ingest(text, 0)) throw Error('Invalid captured population snapshot');
      const body = text.slice(text.indexOf('\n'));
      scratch = dir = mkdtempSync(join(tmpdir(), 'zonem-population-load-'));
      let seq = 0;
      const write = () => { writeFileSync(join(dir, inbox), String(++seq) + body); };
      write();
      refreshTimer = setInterval(() => {
        try { write(); } catch (error) { sourceError ??= error.message; }
      }, 1000);
    }
    link = connectSimulation(dir, populationLevel);
    const deadline = performance.now() + options['timeout-ms'];
    while (!link.ready()) {
      if (!process.connected) return;
      if (performance.now() >= deadline) throw Error(`No complete population snapshot received from ${dir}`);
      await sleep(30);
    }
    sourceSeen = true;
    watchTimer = setInterval(() => {
      const ready = link.ready();
      if (sourceSeen && !ready) sourceStaleEvents++;
      sourceSeen = ready;
    }, 100);

    // Expose only reads to a playtest server. The command queue in the real
    // simulation adapter never receives an operation, even on a bad client frame.
    const simulation = { view: link.view, ready: link.ready, shoot() {}, loot() {}, collect: () => [], leave() {} };
    server = await startServer({
      host, port: 0, accounts, maxPlayers: options.clients, dbPath: ':memory:', playtest: true,
      persistCharacters: false, simulation, onAudit: audit,
    });
    if (!process.connected) await server.close();
  }

  process.on('message', async ({ type, options, accounts, id }) => {
    try {
      if (type === 'departed') {
        // The production audit reports leave after removing the player and
        // recording its resume pose. A TCP close alone cannot prove that.
        if (!online.has(id)) departed(id);
        else if (waitingForDeparture === undefined) waitingForDeparture = id;
        else throw Error('Overlapping churn departure requests');
        return;
      }
      if (type === 'start') await start(options, accounts);
      if (type === 'stop') await close();
      if (!process.connected) return;
      if (type === 'stop') {
        process.send({ type }, () => process.disconnect());
      } else {
        process.send({ type, port: server.port, stats: server.stats(), process: processSample(),
          sourceReady: link.ready(), sourceStaleEvents, sourceError });
      }
    } catch (error) {
      if (process.connected) process.send({ type: 'failure', error: error.message });
    }
  });
}

function request(child, message, timeout) {
  return new Promise((resolve, reject) => {
    const finish = (error, result) => {
      clearTimeout(timer);
      child.off('message', reply);
      child.off('exit', exit);
      child.off('error', finish);
      if (error) reject(error);
      else resolve(result);
    };
    const reply = (result) => {
      if (result.type === 'failure') finish(Error(result.error));
      else if (result.type === message.type) finish(null, result);
    };
    const exit = (code, signal) => finish(Error(`Server exited during ${message.type} (${code ?? signal})`));
    const timer = setTimeout(() => finish(Error(`Timed out waiting for server ${message.type}`)), timeout);
    child.on('message', reply);
    child.once('exit', exit);
    child.once('error', finish);
    child.send(message, (error) => { if (error) finish(error); });
  });
}

export async function drainForReconnect(socket, confirmDeparture, signal) {
  signal.throwIfAborted();
  if (socket.destroyed || socket.readableEnded || socket.writableEnded) throw Error('Old session ended before churn');
  const closed = once(socket, 'close', { signal }).then(([hadError]) => {
    if (hadError || !socket.readableEnded) throw Error('Old session closed without a clean peer EOF');
  });
  socket.end();
  await Promise.all([closed, Promise.resolve().then(confirmDeparture)]);
}

function latency(histogram, count, sum, max) {
  function percentile(fraction) {
    if (!count) return null;
    let seen = 0;
    for (let i = 0; i < histogram.length; i++) {
      seen += histogram[i];
      if (seen >= Math.ceil(count * fraction)) return Math.min(max, latencyBuckets[i]);
    }
  }
  return {
    samples: count, averageMs: count ? Number((sum / count).toFixed(3)) : null,
    p50MsUpper: percentile(0.5), p95MsUpper: percentile(0.95), p99MsUpper: percentile(0.99),
    maxMs: count ? Number(max.toFixed(3)) : null,
  };
}

function makeBot(index, options) {
  let target;
  if (options.scenario === 'distributed') {
    const spawn = cordonSpawn(0), other = cordonSpawn(1);
    const angle = index * Math.PI * (3 - Math.sqrt(5));
    const radius = options.spread * Math.sqrt((index + 0.5) / options.clients);
    target = { x: (spawn.x + other.x) / 2 + Math.cos(angle) * radius, z: spawn.z + Math.sin(angle) * radius };
  }
  return {
    id: `population-${String(index).padStart(4, '0')}`, token: randomBytes(32).toString('hex'), target,
    stats: { rxBytes: 0, txBytes: 0, sceneBytes: 0, sceneRequests: 0, sceneFrames: 0, npcFrames: 0,
      npcRows: 0, peakNpcRows: 0, playerFrames: 0, gracefulCloses: 0, reconnects: 0, streamFailures: 0,
      peakReadBufferBytes: 0, peakWriteBufferBytes: 0, receiveCpuUserUs: 0, receiveCpuSystemUs: 0 },
    histogram: Array(latencyBuckets.length).fill(0), rttSum: 0, rttMax: 0,
  };
}

function openBot(bot, port, options, fail) {
  const socket = net.connect({ host, port });
  socket.setEncoding('utf8');
  socket.setNoDelay(true);
  const decode = decoder(populationLevel), stats = bot.stats;
  const timeout = options['timeout-ms'], now = performance.now();
  const link = { ready: false, placed: false, lastPlayerFrame: now, lastTick: -1,
    nextAction: now, nextPing: now + 1000, ack: 0, closed: false };
  let buffer = '', welcomed = false;

  function failure(kind, detail) {
    if (link.closed) return;
    link.close();
    stats.streamFailures++;
    stats.lastFailure = { kind, detail };
    fail(Error(`${bot.id} ${kind}: ${detail}`));
  }

  function send(message) {
    const wire = JSON.stringify(message) + '\n';
    const bytes = Buffer.byteLength(wire);
    if (socket.writableLength + bytes > writeLimit) return failure('write-buffer', 'send queue exceeded its limit');
    socket.write(wire);
    stats.txBytes += bytes;
    stats.peakWriteBufferBytes = Math.max(stats.peakWriteBufferBytes, socket.writableLength);
  }

  function receiveScene(frame, bytes, at) {
    if (link.sceneSent === undefined || frame.ack !== 0 || !Array.isArray(frame.rows) || frame.rows.length > 112)
      throw Error('unexpected NPC scene response');
    if (at - link.sceneSent >= timeout) throw Error('late NPC scene response');
    const ids = new Set();
    for (const row of frame.rows) {
      if (!row || typeof row.id !== 'string' || ids.has(row.id) || !['s', 'm'].includes(row.kind) ||
          typeof row.section !== 'string' || typeof row.model !== 'string' || typeof row.target !== 'string' ||
          ![row.x, row.y, row.z, row.yaw, row.hp].every(Number.isFinite) || row.hp < 0 || row.hp > 1)
        throw Error('invalid or duplicate NPC row');
      ids.add(row.id);
    }
    const rtt = at - link.sceneSent;
    link.sceneSent = undefined;
    stats.sceneFrames++;
    stats.sceneBytes += bytes;
    stats.npcRows += frame.rows.length;
    stats.peakNpcRows = Math.max(stats.peakNpcRows, frame.rows.length);
    if (frame.rows.length) stats.npcFrames++;
    bot.histogram[latencyBuckets.findIndex((limit) => rtt <= limit)]++;
    bot.rttSum += rtt;
    bot.rttMax = Math.max(bot.rttMax, rtt);
    if (bot.rejoining) {
      stats.reconnects++;
      bot.rejoining = false;
    }
  }

  function receive(raw, bytes) {
    const at = performance.now();
    if (raw.type === 'error' || raw.type === 'correction') throw Error(raw.code ?? raw.type);
    if (raw.type === 'welcome') {
      if (welcomed || raw.id !== bot.id || raw.build !== PLAYTEST || raw.spawn?.level !== populationLevel)
        throw Error('invalid welcome or spawn');
      welcomed = true;
    } else if (raw.type === 'scene') {
      receiveScene(raw, bytes, at);
    } else if (raw.type === 'state' || raw.type === 'delta') {
      if (!welcomed) throw Error('player snapshot before welcome');
      const state = decode(raw);
      const own = state.players.find((pose) => pose.id === bot.id);
      if (!own || own.level !== populationLevel || !Number.isSafeInteger(state.tick) || state.tick <= link.lastTick)
        throw Error('invalid player snapshot');
      if (state.ack !== link.ack) {
        const move = link.move;
        if (!move || state.ack !== move.seq || own.x !== move.x || own.z !== move.z || own.y !== move.y)
          throw Error('move acknowledgement did not match target pose');
        link.ack = state.ack;
        link.move = undefined;
      }
      link.position = own;
      link.lastTick = state.tick;
      link.lastPlayerFrame = at;
      link.ready = true;
      stats.playerFrames++;
    } else if (raw.type !== 'clock' && raw.type !== 'pong') {
      throw Error(`unexpected frame ${raw.type}`);
    }
  }

  socket.once('connect', () => {
    send({ type: 'join', v: 1, delta: true, id: bot.id, token: bot.token, build: PLAYTEST, run: bot.id, ...cordonSpawn(0) });
  });
  socket.on('data', (chunk) => {
    if (link.closed) return;
    const cpu = process.threadCpuUsage();
    try {
      stats.rxBytes += Buffer.byteLength(chunk);
      buffer += chunk;
      stats.peakReadBufferBytes = Math.max(stats.peakReadBufferBytes, Buffer.byteLength(buffer));
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        if (end > frameLimit) throw Error('oversized input frame');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        receive(JSON.parse(line), Buffer.byteLength(line) + 1);
      }
      if (buffer.length > frameLimit) throw Error('oversized partial input frame');
    } catch (error) {
      failure('protocol', error.message);
    } finally {
      const used = process.threadCpuUsage(cpu);
      stats.receiveCpuUserUs += used.user;
      stats.receiveCpuSystemUs += used.system;
    }
  });
  socket.on('error', (error) => failure('socket', error.code ?? error.message));
  socket.once('close', () => { if (!link.draining) failure('close', 'unexpected disconnect'); });

  link.close = () => { link.closed = true; socket.destroy(); };
  link.fail = failure;
  link.drain = async (confirmDeparture, signal) => {
    link.draining = true;
    await drainForReconnect(socket, confirmDeparture, signal);
    if (buffer.length) throw Error('Old session ended with an incomplete frame');
  };
  link.drive = (at, measure, active) => {
    if (link.closed || link.draining) return;
    if (at - link.lastPlayerFrame >= timeout) return failure('timeout', link.ready ? 'player frames' : 'join');
    if (link.move && at - link.move.at >= timeout) return failure('timeout', 'move acknowledgement');
    if (link.sceneSent !== undefined && at - link.sceneSent >= timeout) return failure('timeout', 'NPC scene response');
    if (!link.ready || at < link.nextAction) return;
    if (!link.placed) {
      if (link.move) return;
      const { x, y, z } = link.position;
      const dx = (bot.target?.x ?? x) - x, dz = (bot.target?.z ?? z) - z;
      const distance = Math.hypot(dx, dz);
      if (distance <= 0.001) {
        link.placed = true;
        bot.placedAt = { x, y, z };
      } else {
        const step = Math.min(0.6, distance) / distance;
        const move = { type: 'move', seq: link.ack + 1, x: x + dx * step, y, z: z + dz * step };
        link.move = { ...move, at };
        link.nextAction = at + 110;
        return send(move);
      }
    }
    if (measure && active && link.sceneSent === undefined) {
      link.sceneSent = performance.now();
      link.nextAction = at + 1000 / options.hz;
      stats.sceneRequests++;
      send({ type: 'scene', inventory: idleInventory, actions: [] });
    } else if (!measure && at >= link.nextPing) {
      link.nextPing = at + 1000;
      send({ type: 'ping' });
    }
  };
  return link;
}

function clientSummary(bots) {
  const aggregate = { rxBytes: 0, txBytes: 0, sceneBytes: 0, sceneRequests: 0, sceneFrames: 0, npcFrames: 0,
    npcRows: 0, peakNpcRows: 0, playerFrames: 0, gracefulCloses: 0, reconnects: 0, streamFailures: 0, clientsWithNpcs: 0 };
  const histogram = Array(latencyBuckets.length).fill(0);
  let sum = 0, max = 0;
  for (const bot of bots) {
    for (const key of Object.keys(aggregate)) {
      if (key === 'clientsWithNpcs') aggregate[key] += Number(bot.stats.npcFrames > 0);
      else if (key === 'peakNpcRows') aggregate[key] = Math.max(aggregate[key], bot.stats[key]);
      else aggregate[key] += bot.stats[key];
    }
    for (let i = 0; i < histogram.length; i++) histogram[i] += bot.histogram[i];
    sum += bot.rttSum;
    max = Math.max(max, bot.rttMax);
  }
  return { ...aggregate, rtt: latency(histogram, aggregate.sceneFrames, sum, max) };
}

async function run(options, emit, signal) {
  await emit({ type: 'start', version: 1, zoneM: pkg.version, node: process.version, build: PLAYTEST,
    mode: options.mailbox ? 'live' : 'snapshot', level: populationLevel, options });
  const bots = Array.from({ length: options.clients }, (_, i) => makeBot(i, options));
  const accounts = Object.fromEntries(bots.map(({ id, token }) => [id, token]));
  const child = fork(fileURLToPath(import.meta.url), ['--server-child'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  let failure, baseline, previous, sample, measurementStart, measurementEnd, churn;
  let stopError;
  const fail = (error) => { failure ??= error; };
  child.on('error', fail);
  const timeout = options['timeout-ms'];

  function check() {
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!child.connected) throw Error('Benchmark server disconnected');
  }

  async function sampleServer() {
    const next = await request(child, { type: 'sample' }, timeout);
    sample = { ...next, at: performance.now(), driver: processSample() };
    return sample;
  }

  function checkSource(value) {
    if (value.sourceError) throw Error(`Population feed failed: ${value.sourceError}`);
    if (!value.sourceReady || value.sourceStaleEvents) throw Error('Population feed went stale');
  }

  function beginChurn(bot, now) {
    const old = bot.link;
    const cycle = { bot, deadline: now + timeout };
    const closeSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    bot.rejoining = true;
    old.drain(async () => {
      const ack = await request(child, { type: 'departed', id: bot.id }, timeout);
      if (ack.id !== bot.id) throw Error('Server confirmed departure for a different client');
    }, closeSignal).then(() => {
      if (failure || signal.aborted) return;
      bot.stats.gracefulCloses++;
      bot.link = null;
      cycle.resumeAt = performance.now() + options['offline-ms'];
      cycle.deadline = cycle.resumeAt + timeout;
    }).catch((error) => {
      if (signal.aborted) return;
      old.fail('churn-close', closeSignal.aborted ? 'timed out waiting for TCP close and server departure' : error.message);
    });
    return cycle;
  }

  function telemetry(type, client = clientSummary(bots)) {
    const reference = type === 'summary' ? baseline : previous;
    let server, driver;
    if (sample) {
      const elapsed = Math.max(1, sample.at - (reference?.at ?? sample.at));
      const tickHz = reference ? Number(((sample.stats.tick - reference.stats.tick) * 1000 / elapsed).toFixed(2)) : null;
      server = { ...sample.stats, ...sample.process, tickHz,
        cpuPct: reference ? cpuPercent(sample.process, reference.process, elapsed) : null,
        sourceReady: sample.sourceReady, sourceStaleEvents: sample.sourceStaleEvents };
      driver = { ...sample.driver, cpuPct: reference ? cpuPercent(sample.driver, reference.driver, elapsed) : null };
    }
    return { type, elapsedMs: measurementStart === undefined ? 0 :
      Math.round((measurementEnd ?? sample?.at ?? performance.now()) - measurementStart), server, driver, clients: client };
  }

  try {
    const started = await request(child, { type: 'start', options, accounts }, timeout + 5000);
    sample = { ...started, at: performance.now(), driver: processSample() };
    const port = started.port;
    for (const bot of bots) bot.link = openBot(bot, port, options, fail);
    // The playtest assigns the two Cordon spawns. Walk out under the normal
    // movement budget to distribute clients without overriding server poses.
    const warmupDeadline = performance.now() + timeout + (options.scenario === 'distributed' ? options.spread * 300 : 0);
    while (bots.some((bot) => !bot.link.placed)) {
      check();
      const now = performance.now();
      if (now >= warmupDeadline) throw Error('Timed out distributing clients from the Cordon spawns');
      for (const bot of bots) bot.link.drive(now, false, false);
      await sleep(15);
    }
    baseline = previous = await sampleServer();
    checkSource(baseline);
    measurementStart = baseline.at;
    const end = measurementStart + options.seconds * 1000;
    let nextSample = measurementStart + options['sample-ms'];
    let nextChurn = options['churn-ms'] ? measurementStart + options['churn-ms'] : Infinity;
    let churnIndex = 0;

    for (;;) {
      check();
      const now = performance.now();
      const active = now < end;
      if (churn?.bot.rejoining === false) churn = undefined;
      if (churn && now >= churn.deadline) {
        const detail = churn.resumeAt === undefined ? 'TCP close and server departure' : 'scene after reconnect';
        churn.bot.link?.fail('timeout', detail);
        check();
        throw Error(`${churn.bot.id} timed out waiting for ${detail}`);
      }
      if (churn && !churn.bot.link && now >= churn.resumeAt) churn.bot.link = openBot(churn.bot, port, options, fail);
      if (active && !churn && now >= nextChurn) {
        const bot = bots[churnIndex++ % bots.length];
        // Drain the last scene before beginning the connection close.
        if (bot.link.sceneSent === undefined) {
          churn = beginChurn(bot, now);
          nextChurn = now + options['churn-ms'];
        } else churnIndex--;
      }
      for (const bot of bots) bot.link?.drive(now, true, active || bot.rejoining);
      if (!active && !churn && bots.every((bot) => bot.link.sceneSent === undefined)) break;
      if (now >= nextSample) {
        const next = await sampleServer();
        await emit(telemetry('sample'));
        checkSource(next);
        previous = next;
        nextSample = next.at + options['sample-ms'];
      }
      await sleep(15);
    }
    check();
    const final = await sampleServer();
    measurementEnd = final.at;
    checkSource(final);
    const summary = clientSummary(bots);
    if (summary.clientsWithNpcs < options['min-npc-clients'])
      throw Error(`Only ${summary.clientsWithNpcs} clients received NPC rows (require ${options['min-npc-clients']})`);
    if (options['churn-ms'] > 0 && options['churn-ms'] < options.seconds * 1000 && !summary.reconnects)
      throw Error('No churn reconnect completed');
    if (final.stats.online !== bots.length || final.stats.rejected || summary.sceneRequests !== summary.sceneFrames ||
        summary.gracefulCloses !== summary.reconnects ||
        bots.some((bot) => !bot.stats.sceneFrames)) throw Error('Incomplete or rejected scene traffic');
  } catch (error) {
    fail(error);
    if (child.connected && !signal.aborted) await sampleServer().catch(() => {});
    if (measurementStart !== undefined) measurementEnd ??= performance.now();
  } finally {
    for (const bot of bots) bot.link?.close();
    if (child.connected) {
      try {
        await request(child, { type: 'stop' }, 2000);
      } catch (error) {
        stopError = error;
        child.kill();
      }
    }
  }

  failure ??= stopError;
  const perClient = bots.map((bot) => ({ id: bot.id, position: bot.placedAt, ...bot.stats,
    rtt: latency(bot.histogram, bot.stats.sceneFrames, bot.rttSum, bot.rttMax) }));
  await emit({ ...telemetry('summary'), ok: !failure, ...(failure && { error: failure.message }), perClient });
  if (failure) throw failure;
}

async function main(args) {
  if (args.includes('--help')) {
    console.log(usage);
    return;
  }
  const options = parseOptions(args);
  const cancel = new AbortController();
  const stop = () => cancel.abort(Error('Benchmark interrupted'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await run(options, async (row) => {
      if (process.stdout.write(JSON.stringify(row) + '\n')) return;
      await once(process.stdout, 'drain', { signal: AbortSignal.timeout(options['timeout-ms']) });
    }, cancel.signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === '--server-child' && process.send) await childMain();
    else await main(process.argv.slice(2));
  } catch (error) {
    console.error(`Population load failed: ${error.message}`);
    process.exitCode = 1;
  }
}
