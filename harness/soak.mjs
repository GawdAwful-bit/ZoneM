#!/usr/bin/env node
import { execFile, fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createPopulation, populationLevel } from '../src/population.mjs';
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

const benchmarkPath = fileURLToPath(new URL('./population-load.mjs', import.meta.url));
const reportLimit = 1024 * 1024;
const workerOptions = {
  seconds: [undefined, 1, 604800], clients: [32, 1, 512], hz: [4, 1, 18], spread: [36, 2, 250],
  'churn-ms': [undefined, 100, 600000], 'sample-ms': [5000, 100, 60000], 'timeout-ms': [8000, 500, 30000],
  'startup-ms': [120000, 500, 600000], 'min-npc-clients': [1, 1, 512],
};

function parseHostOptions(args) {
  const { values } = parseArgs({ args, options: Object.fromEntries(
    ['worker', 'output', ...Object.keys(workerOptions)].map((key) => [key, { type: 'string' }]),
  ) });
  if (!values.worker || !values.output || values.seconds === undefined)
    throw Error('Host soak requires --worker, --seconds and --output');
  const options = { worker: resolve(values.worker), output: resolve(values.output) };
  for (const [key, [defaultValue, min, max]] of Object.entries(workerOptions)) {
    const value = values[key] === undefined ? defaultValue : Number(values[key]);
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max ||
        (key !== 'seconds' && !Number.isInteger(value)))) throw Error(`--${key} must be within ${min}–${max}`);
    options[key] = value;
  }
  options['churn-ms'] ??= Math.min(1500, Math.floor(options.seconds * 250));
  if (options['churn-ms'] >= options.seconds * 500) throw Error('--churn-ms must fit within each measurement phase');
  if (options['min-npc-clients'] > options.clients) throw Error('--min-npc-clients cannot exceed --clients');
  return options;
}

async function readMailbox(dir, name) {
  try {
    return await readFile(join(dir, name), 'utf8');
  } catch (error) {
    if (['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) return '';
    throw error;
  }
}

async function checkFeed(population, dir) {
  const error = await readMailbox(dir, 'worker-error.txt');
  if (error.trim()) throw Error(`Native worker reported an error: ${error.trim().slice(0, 500)}`);
  const frame = await readMailbox(dir, 'population-out.txt');
  const now = performance.now();
  if (frame) population.ingest(frame, now);
  return population.ready(now);
}

const runCommand = promisify(execFile);

export async function sampleWorkerProcess(pid, signal, timeout=3000) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid < 1) return null;
  const command = `$p = Get-Process -Id ${pid} -ErrorAction Stop; ` +
    '[pscustomobject]@{cpuMs=$p.TotalProcessorTime.TotalMilliseconds; workingSetBytes=$p.WorkingSet64; ' +
    'privateBytes=$p.PrivateMemorySize64; peakWorkingSetBytes=$p.PeakWorkingSet64} | ConvertTo-Json -Compress';
  const { stdout } = await runCommand('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 4096, signal });
  const sample = JSON.parse(stdout);
  if (![sample.cpuMs, sample.workingSetBytes, sample.privateBytes, sample.peakWorkingSetBytes]
    .every((n) => Number.isFinite(n) && n >= 0)) throw Error('Invalid worker process metrics');
  return sample;
}

async function startHostWorker(path, options) {
  const { startWorker } = await import('../dedicated/worker.mjs');
  return startWorker(path, options);
}

function spawnPopulation(args) {
  return spawn(process.execPath, [benchmarkPath, ...args], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
}

async function benchmarkPhase(scenario, options, dir, emit, signal, abort, spawnBenchmark) {
  signal.throwIfAborted();
  const seconds = options.seconds / 2;
  const args = ['--mailbox', dir, '--scenario', scenario, '--seconds', String(seconds)];
  for (const key of ['clients', 'hz', 'spread', 'churn-ms', 'sample-ms', 'timeout-ms', 'min-npc-clients'])
    args.push(`--${key}`, String(options[key]));
  emit({ type: 'phase-start', scenario, seconds });
  const child = spawnBenchmark(args);
  const exited = new Promise((done) => child.once('close', (code, signal) => done({ code, signal })));
  child.once('error', (error) => abort(Error(`${scenario} benchmark failed to start: ${error.message}`)));
  let forceKill;
  const terminate = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    forceKill = setTimeout(() => child.kill('SIGKILL'), 3000);
    forceKill.unref();
  };
  signal.addEventListener('abort', terminate, { once: true });
  let summary, began = false, buffer = '';
  const warmup = scenario === 'distributed' ? options.spread * 300 : 0;
  const start = performance.now();
  const startupAllowance = warmup + options['timeout-ms'] * 3 + 6000;
  const phaseDeadline = start + startupAllowance + seconds * 1000 + options['timeout-ms'] * 2;
  let reportDeadline = start + startupAllowance + options['sample-ms'];
  const watchdog = setInterval(() => {
    const now = performance.now();
    if (now >= phaseDeadline || now >= reportDeadline) abort(Error(`${scenario} benchmark stopped reporting progress`));
  }, 100);

  function consume(line) {
    if (line.length > reportLimit) throw Error(`${scenario} benchmark emitted an oversized report`);
    const frame = JSON.parse(line);
    if (!['start', 'sample', 'summary'].includes(frame?.type) || summary || (!began && frame.type !== 'start') ||
        (began && frame.type === 'start'))
      throw Error(`${scenario} benchmark emitted an unexpected report`);
    began = true;
    if (frame.type === 'summary') summary = frame;
    if (frame.type !== 'start') reportDeadline = performance.now() + options['sample-ms'] + options['timeout-ms'] * 2;
    emit({ type: 'benchmark', scenario, frame });
    if (frame.clients?.streamFailures > 0) throw Error(`${scenario} benchmark reported stream failures`);
    if (frame.server?.sourceStaleEvents > 0 || frame.server?.sourceReady === false)
      throw Error(`${scenario} benchmark reported a stale population feed`);
    if (summary && !summary.ok) throw Error(`${scenario} benchmark failed: ${summary.error ?? 'unspecified failure'}`);
  }

  try {
    child.stdout.setEncoding('utf8');
    for await (const chunk of child.stdout) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        consume(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      if (buffer.length > reportLimit) throw Error(`${scenario} benchmark emitted an oversized partial report`);
      signal.throwIfAborted();
    }
    const exit = await exited;
    signal.throwIfAborted();
    if (buffer || exit.code !== 0 || !summary?.ok) throw Error(`${scenario} benchmark did not finish (${exit.code ?? exit.signal})`);
    if (!Number.isFinite(summary.elapsedMs) || summary.elapsedMs < seconds * 1000 - 1 ||
        !Number.isSafeInteger(summary.clients?.reconnects) || summary.clients.reconnects < 1 ||
        !Number.isSafeInteger(summary.clients?.clientsWithNpcs) || summary.clients.clientsWithNpcs < options['min-npc-clients'])
      throw Error(`${scenario} benchmark did not complete the duration, churn and NPC coverage checks`);
    return { scenario, elapsedMs: summary.elapsedMs, sceneFrames: summary.clients.sceneFrames,
      npcFrames: summary.clients.npcFrames, reconnects: summary.clients.reconnects };
  } catch (error) {
    abort(error);
    await exited;
    throw signal.reason;
  } finally {
    clearInterval(watchdog);
    clearTimeout(forceKill);
    signal.removeEventListener('abort', terminate);
  }
}

export async function runHostSoak(options, { launchWorker = startHostWorker, spawnBenchmark = spawnPopulation,
  sampleProcess = sampleWorkerProcess, signal } = {}) {
  const fd = openSync(options.output, 'wx');
  const start = performance.now();
  const phases = [];
  const controller = new AbortController();
  const runSignal = controller.signal;
  const abort = (error) => controller.abort(error);
  const onCancel = () => abort(signal.reason);
  signal?.addEventListener('abort', onCancel, { once: true });
  if (signal?.aborted) onCancel();
  const emit = (data) => writeFileSync(fd, JSON.stringify({ wallMs: Date.now(), ...data }) + '\n');
  let worker, watch, telemetry, failure, workerSamples = 0;
  let shuttingDown = false;

  function monitor(task) {
    return task().catch((error) => {
      if (!runSignal.aborted) abort(error);
    });
  }

  try {
    emit({ type: 'host-soak-start', version: 1, zoneM: pkg.version, node: process.version, options });
    runSignal.throwIfAborted();
    worker = await launchWorker(options.worker, { level: populationLevel, persist: false });
    const workerExit = (code, signal) => {
      if (!shuttingDown) abort(Error(`Native worker exited unexpectedly (${code ?? signal})`));
    };
    worker.child.once('exit', workerExit);
    worker.child.once('error', abort);
    if (worker.child.exitCode !== null || worker.child.signalCode !== null)
      workerExit(worker.child.exitCode, worker.child.signalCode);
    runSignal.throwIfAborted();
    const population = createPopulation();
    const deadline = performance.now() + options['startup-ms'];
    while (!(await checkFeed(population, worker.dir))) {
      checkDeadline(performance.now(), deadline, 'first native population snapshot');
      await sleep(100, undefined, { signal: runSignal });
    }
    runSignal.throwIfAborted();
    emit({ type: 'worker-ready', pid: worker.child.pid, level: populationLevel });
    watch = monitor(async () => {
      for (;;) {
        await sleep(200, undefined, { signal: runSignal });
        if (!(await checkFeed(population, worker.dir))) throw Error('Native worker population feed stalled');
      }
    });
    telemetry = monitor(async () => {
      let previous;
      for (;;) {
        let sample;
        try {
          sample = await sampleProcess(worker.child.pid, runSignal);
        } catch (error) {
          if (!runSignal.aborted) emit({ type: 'worker-metrics-unavailable', reason: error.message });
          return;
        }
        if (!sample) {
          emit({ type: 'worker-metrics-unavailable', reason: 'Windows process metrics unavailable' });
          return;
        }
        const now = performance.now();
        const cpuPct = previous && now > previous.at ?
          Number(((sample.cpuMs - previous.cpuMs) * 100 / (now - previous.at)).toFixed(2)) : null;
        emit({ type: 'worker-sample', pid: worker.child.pid, ...sample, cpuPct });
        workerSamples++;
        previous = { at: now, cpuMs: sample.cpuMs };
        await sleep(Math.max(1000, options['sample-ms']), undefined, { signal: runSignal });
      }
    });
    for (const scenario of ['hotspot', 'distributed']) {
      const phase = await benchmarkPhase(scenario, options, worker.dir, emit, runSignal, abort, spawnBenchmark);
      phases.push(phase);
      emit({ type: 'phase-end', ...phase });
    }
    runSignal.throwIfAborted();
  } catch (error) {
    failure = runSignal.aborted ? runSignal.reason : error;
  } finally {
    shuttingDown = true;
    abort(Error('Host soak finished'));
    signal?.removeEventListener('abort', onCancel);
    await Promise.all([watch, telemetry]);
    try {
      await worker?.stop();
    } catch (error) {
      failure = failure ? new AggregateError([failure, error], `${failure.message}; worker shutdown failed: ${error.message}`) : error;
    }
    try {
      emit({ type: 'host-soak-summary', ok: !failure, elapsedMs: Math.round(performance.now() - start),
        phases, workerSamples, ...(failure && { error: failure.message }) });
    } finally {
      closeSync(fd);
    }
  }
  if (failure) throw failure;
  return phases;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--server-child' && process.send) {
    await childMain();
  } else if (process.argv.slice(2).includes('--help')) {
    console.log('Usage: node harness/soak.mjs [--clients N] [--seconds N] [--sample-ms N] [--churn-ms N] [--timeout-ms N]');
    console.log('Host soak: node harness/soak.mjs --worker DIR --seconds N --output FILE [--clients N] [--hz N] [--spread M] [--churn-ms N] [--sample-ms N] [--startup-ms N] [--timeout-ms N] [--min-npc-clients N]');
  } else {
    const cancel = new AbortController();
    const stop = () => cancel.abort(Error('Soak interrupted'));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const args = process.argv.slice(2);
      if (args.some((arg) => arg === '--worker' || arg.startsWith('--worker='))) {
        const options = parseHostOptions(args);
        if (await readMailbox(options.worker, '.zonem-host') !== 'ZoneM host worker\n')
          throw Error('--worker must be a disposable directory provisioned by dedicated/worker.mjs setup');
        await runHostSoak(options, { signal: cancel.signal });
        console.log(`Host soak report saved to ${options.output}`);
      } else {
        const options = parseOptions(args);
        const emit = async (row) => {
          if (process.stdout.write(JSON.stringify(row) + '\n')) return;
          const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(options['timeout-ms'])]);
          await once(process.stdout, 'drain', { signal });
        };
        await runSoak(options, emit, cancel.signal);
      }
    } catch (error) {
      console.error(`Soak failed: ${error.message}`);
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}
