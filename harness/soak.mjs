#!/usr/bin/env node
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { decoder } from '../src/replication.mjs';
import pkg from '../package.json' with { type: 'json' };

const host = '127.0.0.1';
const levels = ['l01_escape', 'l02_garbage'];
const lineLimit = 128 * 1024;
const writeLimit = 16 * 1024;
const pauseMs = 200;
const pollMs = 20;
const settings = {
  clients: [12, 4, 128],
  seconds: [10, 0.5, 604800],
  'sample-ms': [2000, 100, 60000],
  'churn-ms': [1500, 100, 60000],
  'timeout-ms': [4000, 500, 30000],
};

export function checkDeadline(now, deadline, operation) {
  if (now >= deadline) throw Error(`Timed out waiting for ${operation}`);
}

function parseOptions(args) {
  const options = Object.fromEntries(Object.entries(settings).map(([key, [value]]) => [key, value]));
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2);
    if (!args[i].startsWith('--') || !Object.hasOwn(settings, key)) throw Error(`Unknown option ${args[i]}`);
    const [, min, max] = settings[key];
    const value = Number(args[i + 1]);
    if (!Number.isFinite(value) || value < min || value > max || (key !== 'seconds' && !Number.isInteger(value)))
      throw Error(`--${key} must be ${key === 'seconds' ? 'a number' : 'an integer'} from ${min} to ${max}`);
    options[key] = value;
  }
  return options;
}

function processSample() {
  const { rss, heapUsed } = process.memoryUsage();
  const { user, system } = process.cpuUsage();
  return { rssBytes: rss, heapUsedBytes: heapUsed, cpuUserUs: user, cpuSystemUs: system };
}

function processTelemetry(current, previous, elapsedMs) {
  const cpuUs = current.cpuUserUs + current.cpuSystemUs - previous.cpuUserUs - previous.cpuSystemUs;
  return { ...current, cpuPct: Number((cpuUs / elapsedMs / 10).toFixed(2)) };
}

async function childMain() {
  let server;
  process.once('disconnect', () => server?.close().catch(() => {}));
  process.on('message', async ({ type, accounts }) => {
    try {
      if (type === 'start') {
        const { startServer } = await import('../src/server.mjs');
        server = await startServer({ host, port: 0, accounts, maxPlayers: Object.keys(accounts).length, dbPath: ':memory:' });
        if (!process.connected) return await server.close();
      }
      if (type === 'stop') await server.close();
      if (process.connected) {
        process.send({ type, port: server.port, stats: server.stats(), process: processSample() });
        if (type === 'stop') process.disconnect();
      }
    } catch (error) {
      if (process.connected) process.send({ type: 'failure', message: error.message });
    }
  });
}

function request(child, message, timeout) {
  return new Promise((resolve, reject) => {
    function finish(error, value) {
      clearTimeout(timer);
      child.off('message', reply);
      child.off('exit', exit);
      child.off('error', finish);
      error ? reject(error) : resolve(value);
    }
    function reply(value) {
      if (value.type === 'failure') finish(Error(value.message));
      else if (value.type === message.type) finish(null, value);
    }
    function exit(code, signal) {
      finish(Error(`Server exited during ${message.type} (${code ?? signal})`));
    }
    const timer = setTimeout(() => finish(Error(`Timed out waiting for server ${message.type}`)), timeout);
    child.on('message', reply);
    child.once('exit', exit);
    child.once('error', finish);
    child.send(message, (error) => { if (error) finish(error); });
  });
}

function openBot(bot, port, totals, timeout, fail) {
  const level = levels[bot.map];
  const x = bot.index * 0.25;
  const decode = decoder(level);
  const socket = net.connect({ host, port });
  socket.setEncoding('utf8');
  socket.setNoDelay(true);
  let buffer = '', closed = false, welcomed = false;
  const state = {
    ready: false, joinDeadline: performance.now() + timeout, lastSnapshot: 0, tick: 0, ack: 0,
    nextAction: 0, pausedUntil: 0, visible: new Set(), pending: null, pauseRecovery: false,
  };
  const label = `${bot.id} on ${level}`;

  function send(message) {
    const wire = JSON.stringify(message) + '\n';
    if (socket.writableLength + Buffer.byteLength(wire) > writeLimit) throw Error(`${label} exceeded the write queue limit`);
    socket.write(wire);
    totals.clientTxBytes += Buffer.byteLength(wire);
  }

  function receive(raw) {
    if (raw.type === 'error' || raw.type === 'correction') throw Error(`${label}: ${raw.code ?? raw.type}`);
    const now = performance.now();
    if (!state.ready) checkDeadline(now, state.joinDeadline, `${label} first snapshot`);
    else checkDeadline(now, state.lastSnapshot + timeout, `${label} snapshot progress`);
    if (raw.type === 'welcome') {
      if (welcomed || raw.id !== bot.id || raw.delta !== bot.delta) throw Error(`${label} received an invalid welcome`);
      welcomed = true;
      return;
    }
    if (raw.type === 'pong') {
      if (state.pending?.kind !== 'ping') throw Error(`${label} received an unsolicited pong`);
      checkDeadline(now, state.pending.deadline, `${label} pong`);
      state.pending = null;
      totals.pongs++;
      return;
    }
    if (!welcomed || !['state', 'delta'].includes(raw.type)) throw Error(`${label} received ${raw.type} out of sequence`);
    const frame = decode(raw);
    const visible = new Set(frame.players.map((pose) => pose.id));
    const own = frame.players.find((pose) => pose.id === bot.id);
    if (!Number.isSafeInteger(frame.tick) || frame.tick <= state.tick || !own || frame.players.length > 48 ||
        visible.size !== frame.players.length || frame.players.some((pose) => pose.level !== level))
      throw Error(`${label} received an inconsistent snapshot`);
    if (!state.ready && (raw.type !== 'state' || frame.ack !== 0 || own.x !== x || own.y !== 0 || own.z !== 0))
      throw Error(`${label} first snapshot did not contain its initial pose and acknowledgement`);
    if (frame.ack !== state.ack) {
      const pending = state.pending;
      if (pending?.kind !== 'move' || pending.seq !== frame.ack || own.x !== pending.x || own.y !== 0 || own.z !== 0)
        throw Error(`${label} received an invalid move acknowledgement`);
      checkDeadline(now, pending.deadline, `${label} move ack`);
      state.ack = frame.ack;
      state.pending = null;
      totals.acknowledgedMoves++;
    }
    if (state.pauseRecovery) {
      totals.readResumes++;
      state.pauseRecovery = false;
    }
    state.ready = true;
    state.tick = frame.tick;
    state.visible = visible;
    state.lastSnapshot = now;
    totals.clientSnapshots++;
    if (raw.type === 'delta') totals.deltaSnapshots++;
    else totals.fullSnapshots++;
  }

  socket.once('connect', () => {
    try {
      send({ type: 'join', v: 1, id: bot.id, token: bot.token, delta: bot.delta, level, x, y: 0, z: 0 });
    } catch (error) {
      fail(error);
    }
  });
  socket.on('data', (chunk) => {
    if (closed) return;
    totals.clientRxBytes += Buffer.byteLength(chunk);
    buffer += chunk;
    try {
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        if (end > lineLimit) throw Error(`${label} received an oversized frame`);
        const raw = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        receive(raw);
      }
      if (buffer.length > lineLimit) throw Error(`${label} received an oversized partial frame`);
    } catch (error) {
      fail(error);
      socket.destroy();
    }
  });
  socket.on('error', (error) => { if (!closed) fail(error); });
  socket.once('close', () => { if (!closed) fail(Error(`${label} disconnected unexpectedly`)); });

  return {
    state,
    close() {
      closed = true;
      socket.destroy();
    },
    pause(now) {
      state.pausedUntil = now + pauseMs;
      socket.pause();
      totals.readPauses++;
    },
    drive(now, active) {
      if (!state.ready) return checkDeadline(now, state.joinDeadline, `${label} first snapshot`);
      if (state.pausedUntil) {
        if (now < state.pausedUntil) return;
        state.pausedUntil = 0;
        state.pauseRecovery = true;
        socket.resume();
      }
      checkDeadline(now, state.lastSnapshot + timeout, `${label} snapshot progress`);
      if (state.pending) return checkDeadline(now, state.pending.deadline, `${label} ${state.pending.kind} response`);
      if (!active || state.pauseRecovery || now < state.nextAction || socket.writableNeedDrain) return;
      if (bot.index < 2) {
        send({ type: 'ping' });
        state.pending = { kind: 'ping', deadline: now + timeout };
        state.nextAction = now + 1000;
      } else {
        const seq = state.ack + 1;
        const target = x + (seq % 2 ? 0.125 : -0.125);
        send({ type: 'move', seq, x: target, y: 0, z: 0 });
        state.pending = { kind: 'move', deadline: now + timeout, seq, x: target };
        state.nextAction = now + 150;
      }
    },
  };
}

async function runSoak(options, emit, signal) {
  const timeout = options['timeout-ms'];
  const bots = Array.from({ length: options.clients }, (_, index) => ({
    index, id: `soak-${index}`, map: index % 2, delta: index % 3 !== 2, token: randomBytes(32).toString('hex'),
  }));
  const accounts = Object.fromEntries(bots.map((bot) => [bot.id, bot.token]));
  // Churn the clients closest to the map observers so their departure and
  // arrival can be verified even when a crowded snapshot caps visibility.
  const churnEnd = Math.min(32, bots.length);
  const totals = {
    clientTxBytes: 0, clientRxBytes: 0, clientSnapshots: 0, fullSnapshots: 0, deltaSnapshots: 0,
    acknowledgedMoves: 0, pongs: 0, churnCompleted: 0, readPauses: 0, readResumes: 0,
  };
  const child = fork(fileURLToPath(import.meta.url), ['--server-child'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  let fatal, churn, churnIndex = 3;
  const fail = (error) => { fatal ??= error; };
  child.on('error', fail);
  function checkRun() {
    signal.throwIfAborted();
    if (fatal) throw fatal;
    if (!child.connected) throw Error('Server process disconnected unexpectedly');
  }
  function beginChurn(now) {
    const bot = bots[churnIndex];
    if (!bots[bot.map].peer.state.visible.has(bot.id)) return;
    churnIndex = 3 + (churnIndex - 2) % (churnEnd - 3);
    bot.peer.close();
    bot.peer = null;
    churn = { bot, phase: 'leave', deadline: now + timeout };
  }
  function stepChurn(now, port) {
    if (!churn) return;
    const { bot, phase, deadline } = churn;
    checkDeadline(now, deadline, `${bot.id} map ${phase}`);
    const observed = bots[bot.map].peer.state.visible.has(bot.id);
    if (phase === 'leave' && !observed) {
      bot.map = 1 - bot.map;
      bot.peer = openBot(bot, port, totals, timeout, fail);
      churn = { bot, phase: 'join', deadline: now + timeout };
    } else if (phase === 'join' && observed && bot.peer.state.ready && bot.peer.state.ack > 0) {
      totals.churnCompleted++;
      churn = null;
    }
  }

  try {
    const { port } = await request(child, { type: 'start', accounts }, Math.max(timeout, 5000));
    await emit({ type: 'start', version: 1, zoneM: pkg.version, node: process.version, options });
    for (const bot of bots) bot.peer = openBot(bot, port, totals, timeout, fail);
    while (bots.some((bot) => !bot.peer.state.ready)) {
      checkRun();
      const now = performance.now();
      for (const bot of bots) bot.peer.drive(now, false);
      await sleep(pollMs);
    }
    const initial = await request(child, { type: 'sample' }, timeout);
    const start = performance.now();
    const end = start + options.seconds * 1000;
    let nextChurn = start + options['churn-ms'], nextSample = start + options['sample-ms'];
    const baseline = { at: start, ...initial, client: processSample(), clientRxBytes: totals.clientRxBytes };
    let lastSample = baseline;

    async function report(type) {
      const sample = await request(child, { type: 'sample' }, timeout);
      checkRun();
      if (type === 'summary' && (sample.stats.online !== bots.length || sample.stats.rejected !== 0 || !totals.acknowledgedMoves))
        throw Error('Soak ended with missing clients, rejected traffic or no acknowledged moves');
      const now = performance.now();
      const client = processSample();
      const previous = type === 'summary' ? baseline : lastSample;
      const elapsed = Math.max(1, now - previous.at);
      await emit({
        type, ...(type === 'summary' ? { options } : {}), elapsedMs: Math.round(now - start),
        server: {
          ...sample.stats,
          tickHz: Number(((sample.stats.tick - previous.stats.tick) * 1000 / elapsed).toFixed(2)),
          snapshotBytesPerSec: Math.round((sample.stats.bytes - previous.stats.bytes) * 1000 / elapsed),
          ...processTelemetry(sample.process, previous.process, elapsed),
        },
        clients: {
          ...totals, rxBytesPerSec: Math.round((totals.clientRxBytes - previous.clientRxBytes) * 1000 / elapsed),
          ...processTelemetry(client, previous.client, elapsed),
        },
      });
      lastSample = { at: now, ...sample, client, clientRxBytes: totals.clientRxBytes };
    }

    for (;;) {
      checkRun();
      const now = performance.now();
      const active = now < end;
      stepChurn(now, port);
      if (active && !churn && now >= nextChurn) {
        beginChurn(now);
        if (churn) {
          nextChurn = now + options['churn-ms'];
          const reader = bots[2].peer;
          if (!reader.state.pausedUntil && !reader.state.pauseRecovery) reader.pause(now);
        } else checkDeadline(now, nextChurn + timeout, 'source observer to see the churn client');
      }
      for (const bot of bots) bot.peer?.drive(now, active || churn?.bot === bot);
      if (!active && !churn && bots.every(({ peer }) => !peer.state.pending && !peer.state.pausedUntil && !peer.state.pauseRecovery)) break;
      if (now >= nextSample) {
        await report('sample');
        nextSample = performance.now() + options['sample-ms'];
      }
      await sleep(pollMs);
    }

    await report('summary');
  } finally {
    for (const bot of bots) bot.peer?.close();
    if (child.connected) {
      try {
        await request(child, { type: 'stop' }, 2000);
      } catch {
        child.kill();
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--server-child' && process.send) {
    await childMain();
  } else if (process.argv.slice(2).includes('--help')) {
    console.log('Usage: node harness/soak.mjs [--clients N] [--seconds N] [--sample-ms N] [--churn-ms N] [--timeout-ms N]');
  } else {
    const cancel = new AbortController();
    const stop = () => cancel.abort(Error('Soak interrupted'));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const options = parseOptions(process.argv.slice(2));
      const emit = async (row) => {
        if (process.stdout.write(JSON.stringify(row) + '\n')) return;
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(options['timeout-ms'])]);
        await once(process.stdout, 'drain', { signal });
      };
      await runSoak(options, emit, cancel.signal);
    } catch (error) {
      console.error(`Soak failed: ${error.message}`);
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}
