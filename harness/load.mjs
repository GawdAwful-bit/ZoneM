#!/usr/bin/env node
import net from 'node:net';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { decoder } from '../src/replication.mjs';

// The child owns the server so load generation cannot block its event loop.
if (process.argv[2] === '--server-child') {
  process.on('message', async (message) => {
    try {
      if (message.type === 'start') {
        const { startServer } = await import('../src/server.mjs');
        const server = await startServer({
          port: 0,
          maxPlayers: Object.keys(message.accounts).length,
          accounts: message.accounts,
          dbPath: ':memory:',
        });
        process.on('message', async (command) => {
          if (command.type === 'stop') {
            try {
              const stats = server.stats();
              await server.close();
              process.send?.({ type: 'stopped', stats });
            } catch (error) {
              process.send?.({ type: 'childError', error: String(error.stack || error) });
            }
          }
        });
        process.send?.({ type: 'ready', port: server.port });
      }
    } catch (error) {
      process.send?.({ type: 'childError', error: String(error.stack || error) });
    }
  });
} else {
  await main();
}

async function main() {
  const options = { players: 128, seconds: 10, scenario: 'distributed', hz: 10, timeout: 15, delta: true };
  try {
    for (let i = 2; i < process.argv.length; i++) {
      const arg = process.argv[i];
      if (arg === '--help') {
        console.log(
          'Usage: node harness/load.mjs [--players N] [--seconds N] [--scenario distributed|hotspot] [--hz N] [--timeout N] [--full]',
        );
        return;
      }
      if (arg === '--full') {
        options.delta = false;
        continue;
      }
      const key = arg.slice(2);
      if (
        !arg.startsWith('--') ||
        !Object.hasOwn(options, key) ||
        key === 'delta' ||
        i + 1 === process.argv.length
      )
        throw new Error(`Unknown or incomplete option: ${arg}`);
      options[key] = key === 'scenario' ? process.argv[++i] : Number(process.argv[++i]);
    }
    if (
      !Number.isInteger(options.players) ||
      options.players < 1 ||
      options.players > 10000 ||
      !Number.isFinite(options.seconds) ||
      options.seconds <= 0 ||
      !Number.isFinite(options.hz) ||
      options.hz <= 0 ||
      options.hz > 20 ||
      !Number.isFinite(options.timeout) ||
      options.timeout <= 0 ||
      !['distributed', 'hotspot'].includes(options.scenario)
    )
      throw new Error(
        'Invalid options; players must be 1â€“10000, seconds and timeout positive, hz > 0 and <= 20, and scenario distributed or hotspot',
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  const accounts = Object.fromEntries(
    Array.from({ length: options.players }, (_, i) => [
      `bot-${String(i).padStart(5, '0')}`,
      randomBytes(32).toString('hex'),
    ]),
  );
  const bots = Object.keys(accounts).map((id, i) => {
    // Pair adjacent IDs at the same coordinates but on different levels.
    const n = options.scenario === 'distributed' ? Math.floor(i / 2) : i;
    return {
      id,
      level: options.scenario === 'distributed' && i % 2 ? 'l02_garbage' : 'l01_escape',
      x: options.scenario === 'hotspot' ? (n % 10) * 0.1 : (n % 16) * 10,
      z: options.scenario === 'hotspot' ? Math.floor(n / 10) * 0.1 : Math.floor(n / 16) * 10,
      seq: 0,
      ack: 0,
      snapshots: 0,
      measuredSnapshots: 0,
      lastMeasuredAt: null,
      intervals: [],
      sentAt: new Map(),
      positions: new Map([[0, options.scenario === 'hotspot' ? (n % 10) * 0.1 : (n % 16) * 10]]),
      lastTick: -1,
      peerSeen: false,
      welcomed: false,
      buffer: '',
      socket: null,
      welcomeTimer: null,
    };
  });
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const errors = [];
  let errorCount = 0;
  let closing = false;
  let serverStats = null;
  const fail = (message) => {
    errorCount++;
    if (errors.length < 100) errors.push(message);
  };
  const child = fork(new URL(import.meta.url), ['--server-child'], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let childExit;
  let serverReady = false;
  child.on('exit', (code, signal) => {
    childExit = `server exited (code ${code}, signal ${signal})`;
    if (!closing) fail(childExit);
  });
  const waitMessage = (type, timeoutMs) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new Error(`Timed out waiting for server ${type}`)), timeoutMs);
      const onMessage = (msg) => {
        if (msg.type === 'childError') done(new Error(msg.error));
        else if (msg.type === type) done(null, msg);
      };
      const onExit = () => done(new Error(childExit || 'Server exited'));
      function done(error, value) {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
        error ? reject(error) : resolve(value);
      }
      child.on('message', onMessage);
      child.once('exit', onExit);
    });
  const deadline = options.timeout * 1000;
  const started = performance.now();
  let runStarted = 0;
  let measureUntil = 0;
  let sent = 0;
  const latencies = [];
  try {
    const ready = waitMessage('ready', deadline);
    child.send({ type: 'start', accounts });
    const { port } = await ready;
    serverReady = true;
    await Promise.all(
      bots.map(
        (bot) =>
          new Promise((resolve, reject) => {
            let settled = false;
            bot.welcomeTimer = setTimeout(() => finish(new Error(`${bot.id}: welcome timeout`)), deadline);
            function finish(error) {
              if (settled) return;
              settled = true;
              clearTimeout(bot.welcomeTimer);
              bot.welcomeTimer = null;
              error ? reject(error) : resolve();
            }
            const socket = (bot.socket = net.createConnection({ host: '127.0.0.1', port }));
            socket.setEncoding('utf8');
            socket.setNoDelay(true);
            const decode = decoder(bot.level);
            socket.on('connect', () =>
              socket.write(
                JSON.stringify({
                  type: 'join',
                  v: 1,
                  delta: options.delta,
                  id: bot.id,
                  token: accounts[bot.id],
                  level: bot.level,
                  x: bot.x,
                  y: 0,
                  z: bot.z,
                }) + '\n',
              ),
            );
            socket.on('data', (chunk) => {
              bot.buffer += chunk;
              if (bot.buffer.length > 2_000_000) {
                fail(`${bot.id}: oversized input buffer`);
                socket.destroy();
                return;
              }
              let end;
              while ((end = bot.buffer.indexOf('\n')) !== -1) {
                const line = bot.buffer.slice(0, end);
                bot.buffer = bot.buffer.slice(end + 1);
                let message;
                try {
                  message = decode(JSON.parse(line));
                } catch {
                  fail(`${bot.id}: invalid snapshot or JSON`);
                  continue;
                }
                if (message.type === 'welcome') {
                  if (message.id !== bot.id || bot.welcomed) fail(`${bot.id}: invalid or duplicate welcome`);
                  bot.welcomed = true;
                  finish();
                } else if (message.type === 'error') {
                  fail(`${bot.id}: server error ${message.code}`);
                  finish(new Error(`${bot.id}: server error ${message.code}`));
                } else if (message.type === 'state') {
                  bot.snapshots++;
                  const now = performance.now();
                  const measured = runStarted && now >= runStarted && now < measureUntil;
                  if (measured) {
                    bot.measuredSnapshots++;
                    if (bot.lastMeasuredAt !== null) bot.intervals.push(now - bot.lastMeasuredAt);
                    bot.lastMeasuredAt = now;
                  }
                  if (!bot.welcomed) fail(`${bot.id}: state before welcome`);
                  if (!Number.isInteger(message.tick) || message.tick <= bot.lastTick)
                    fail(`${bot.id}: non-increasing tick ${message.tick}`);
                  else bot.lastTick = message.tick;
                  if (!Number.isInteger(message.ack) || message.ack < bot.ack || message.ack > bot.seq)
                    fail(`${bot.id}: invalid ack ${message.ack}`);
                  else {
                    if (measured && message.ack > bot.ack && bot.sentAt.has(message.ack))
                      latencies.push(now - bot.sentAt.get(message.ack));
                    bot.ack = message.ack;
                  }
                  if (!Array.isArray(message.players)) {
                    fail(`${bot.id}: missing players array`);
                    continue;
                  }
                  if (message.players.length > 48) fail(`${bot.id}: snapshot exceeds 48 players`);
                  const seen = new Set();
                  let self;
                  for (const player of message.players) {
                    if (!player || !byId.has(player.id) || seen.has(player.id)) {
                      fail(`${bot.id}: unknown or duplicate player`);
                      continue;
                    }
                    seen.add(player.id);
                    const other = byId.get(player.id);
                    if (
                      other.level !== bot.level ||
                      (player.level !== undefined && player.level !== bot.level)
                    )
                      fail(`${bot.id}: player from another level`);
                    if (![player.x, player.y, player.z].every(Number.isFinite))
                      fail(`${bot.id}: invalid player coordinates`);
                    if (player.id === bot.id) self = player;
                    else bot.peerSeen = true;
                  }
                  if (!self) fail(`${bot.id}: snapshot missing self`);
                  else {
                    const expectedX = bot.positions.get(message.ack);
                    if (
                      expectedX !== undefined &&
                      (Math.abs(self.x - expectedX) > 1e-6 ||
                        Math.abs(self.y) > 1e-6 ||
                        Math.abs(self.z - bot.z) > 1e-6)
                    )
                      fail(`${bot.id}: self position differs from ack ${message.ack}`);
                    for (const player of message.players)
                      if (
                        player &&
                        [player.x, player.y, player.z].every(Number.isFinite) &&
                        Math.hypot(player.x - self.x, player.y - self.y, player.z - self.z) > 150.001
                      )
                        fail(`${bot.id}: player outside 150 metres`);
                  }
                  if (
                    measured &&
                    now - runStarted >= 500 &&
                    options.scenario === 'hotspot' &&
                    message.players.length !== Math.min(48, bots.length)
                  )
                    fail(
                      `${bot.id}: hotspot snapshot has ${message.players.length} players, expected ${Math.min(48, bots.length)}`,
                    );
                }
              }
            });
            socket.on('error', (error) => {
              if (!closing) fail(`${bot.id}: socket error ${error.message}`);
              finish(error);
            });
            socket.on('close', () => {
              if (!closing) {
                fail(`${bot.id}: unexpected disconnect`);
                finish(new Error(`${bot.id}: disconnected`));
              }
            });
          }),
      ),
    );
    runStarted = performance.now();
    measureUntil = runStarted + options.seconds * 1000;
    const period = 1000 / options.hz;
    let round = 0;
    while (round < Math.ceil(options.hz * options.seconds) && performance.now() < measureUntil) {
      round++;
      for (const bot of bots) {
        // Alternating a small displacement keeps speed well below 8 m/s.
        bot.seq++;
        const x = bot.x + (round % 2 ? 0.01 : 0);
        bot.positions.set(bot.seq, x);
        bot.sentAt.set(bot.seq, performance.now());
        bot.socket.write(JSON.stringify({ type: 'move', seq: bot.seq, x, y: 0, z: bot.z }) + '\n');
        sent++;
      }
      const target = runStarted + round * period;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, target - performance.now())));
    }
    // Give the last moves time to be acknowledged without counting drain time as load time.
    const drainUntil = performance.now() + deadline;
    while (bots.some((bot) => bot.ack < bot.seq) && performance.now() < drainUntil && !childExit)
      await new Promise((resolve) => setTimeout(resolve, 25));
    for (const bot of bots) {
      if (!bot.measuredSnapshots) fail(`${bot.id}: received no snapshots during load`);
      if (
        bots.some(
          (other) =>
            other !== bot && other.level === bot.level && Math.hypot(other.x - bot.x, other.z - bot.z) < 149,
        ) &&
        !bot.peerSeen
      )
        fail(`${bot.id}: never saw a nearby peer`);
      if (bot.ack < bot.seq) fail(`${bot.id}: ack ${bot.ack} did not reach sent sequence ${bot.seq}`);
    }
  } catch (error) {
    fail(String(error.message || error));
  } finally {
    closing = true;
    for (const bot of bots) {
      clearTimeout(bot.welcomeTimer);
      bot.socket?.destroy();
    }
    if (child.connected && serverReady) {
      try {
        const stopped = waitMessage('stopped', deadline);
        child.send({ type: 'stop' });
        serverStats = (await stopped).stats;
      } catch (error) {
        fail(`Server cleanup: ${error.message}`);
      }
    }
    if (child.exitCode === null) child.kill();
  }
  const snapshots = bots.reduce((sum, bot) => sum + bot.snapshots, 0);
  const percentile = (values, p) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2));
  };
  const cadence = bots.map((bot) => ({
    id: bot.id,
    snapshots: bot.measuredSnapshots,
    intervalMs: {
      p50: percentile(bot.intervals, 0.5),
      p95: percentile(bot.intervals, 0.95),
      max: percentile(bot.intervals, 1),
    },
  }));
  const report = {
    ok: errorCount === 0,
    options,
    elapsedSeconds: Number(((performance.now() - started) / 1000).toFixed(3)),
    loadSeconds: options.seconds,
    welcomed: bots.filter((bot) => bot.welcomed).length,
    movesSent: sent,
    snapshots,
    snapshotsPerSecond: Number((snapshots / options.seconds).toFixed(2)),
    minSnapshotsPerBot: Math.min(...bots.map((bot) => bot.snapshots)),
    minAck: Math.min(...bots.map((bot) => bot.ack)),
    ackLatencyMs: {
      samples: latencies.length,
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: percentile(latencies, 1),
    },
    cadence,
    serverStats,
    errorCount,
    errors,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
