import { execFileSync, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import net from 'node:net';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// Keep committed server modules out of the parent's decoder cache and vice versa.
const fixture = import.meta.main && process.send && process.argv[2] === '--fixture-server';
const { sceneDecoder } = fixture ? {} : await import('../src/replication.mjs');
const host = '127.0.0.1';
const intervals = [250, 165];
const npcLimit = 112;
const peerLimit = 47;
const workerSampleMs = 240;
const clientMoveMs = 100;
const timeoutMs = 5000;
const round = (value) => Number(value.toFixed(3));
const project = new URL('../', import.meta.url);
const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(project), encoding: 'utf8' });
const idle = { weapon: 'wpn_pm', loaded: 8, reserve: 24, hp: 1, compatible: 24, condition: 0.9 };
const stock = [
  ['s', 'sim_default_stalker_2', 'actors/stalker_neutral/stalker_neutral_2', '0:0:wpn_ak74'],
  ['s', 'sim_default_bandit_1', 'actors/stalker_bandit/stalker_bandit1a', '0:0:wpn_pm'],
  ['m', 'dog_weak', 'monsters/dog/dog_brown'],
  ['m', 'flesh_normal', 'monsters/flesh/flesh'],
];

async function fixtureServer(revision) {
  // Supply committed server modules to the child without staging files or changing the worktree.
  if (revision) registerHooks({
    load(url, context, next) {
      const path = url.startsWith(project.href) && url.slice(project.href.length);
      if (path && /^(src|modules)\/[a-zA-Z0-9_./-]+\.mjs$/.test(path))
        return { format: 'module', source: git(['show', `${revision}:${path}`]), shortCircuit: true };
      return next(url, context);
    },
  });
  const [{ createPopulation }, { startServer }, { cordonSpawn, PLAYTEST }] = await Promise.all([
    import('../src/population.mjs'), import('../src/server.mjs'), import('../src/world.mjs'),
  ]);
  const packageText = revision ? git(['show', `${revision}:package.json`]) : readFileSync(new URL('package.json', project), 'utf8');
  let server, feed, baseline, query, lag;
  async function close() {
    clearInterval(feed);
    lag?.disable();
    await server?.close();
  }
  process.once('disconnect', () => { close().catch(() => { process.exitCode = 1; }); });
  process.on('message', async ({ verb, accounts, npcs }) => {
    try {
      let reply;
      if (verb === 'start') {
        const population = createPopulation();
        const origin = cordonSpawn(0);
        let seq = 0;
        const sample = () => {
          seq++;
          const lines = [String(seq)];
          for (let i = 0; i < npcs; i++) {
            const [kind, section, model, held] = stock[i % stock.length];
            const dx = (i % 16 - 7.5) * 3.1 + Math.sin(seq * 0.14 + i) * 1.4;
            const dz = (Math.floor(i / 16) - 4) * 3.8 + Math.cos(seq * 0.16 + i) * 1.6;
            const target = i % 7 === 0 ? 'actor' : '-';
            lines.push(`n e1_npc_${i} ${(origin.x + dx).toFixed(4)} ${origin.y} ${(origin.z + dz).toFixed(4)} ` +
              `${(Math.sin(seq * 0.08 + i) * Math.PI).toFixed(6)} ${i % 13 === 0 ? '0.83' : '1'} ${kind} ${section} ${model} ${target}` +
              (held ? ' ' + held : ''));
          }
          if (!population.ingest(lines.join('\n') + '\nEND\n', performance.now())) throw Error('Invalid synthetic population');
        };
        sample();
        feed = setInterval(sample, workerSampleMs);
        const simulation = {
          view(pose, now) {
            const start = performance.now();
            const rows = population.view(pose, now);
            if (query) {
              const ms = performance.now() - start;
              query.calls++;
              query.totalMs += ms;
              query.maxMs = Math.max(query.maxMs, ms);
            }
            return rows;
          },
          collect: () => [],
          leave() {},
        };
        server = await startServer({ port: 0, host, accounts, maxPlayers: Object.keys(accounts).length,
          playtest: true, persistCharacters: false, simulation });
        reply = { port: server.port, build: PLAYTEST, spawn: origin, version: JSON.parse(packageText).version };
      } else if (verb === 'begin') {
        baseline = { stats: server.stats(), cpu: process.cpuUsage(), started: performance.now() };
        query = { calls: 0, totalMs: 0, maxMs: 0 };
        lag = monitorEventLoopDelay({ resolution: 1 });
        lag.enable();
      } else if (verb === 'end') {
        lag.disable();
        const final = server.stats();
        const cpu = process.cpuUsage(baseline.cpu);
        const elapsedMs = performance.now() - baseline.started;
        const counters = ['tick', 'moves', 'rejected', 'snapshots', 'skipped', 'bytes', 'overruns'];
        reply = { elapsedMs: round(elapsedMs), online: final.online, peakOnline: final.peakPlayers,
          ...Object.fromEntries(counters.map((key) => [key, final[key] - baseline.stats[key]])),
          maxTickMs: round(final.maxTickMs), cpuPctOneCore: round((cpu.user + cpu.system) / elapsedMs / 10),
          eventLoopP95Ms: round(lag.percentile(95) / 1e6), eventLoopMaxMs: round(lag.max / 1e6),
          populationView: { calls: query.calls, meanMs: round(query.totalMs / Math.max(1, query.calls)), maxMs: round(query.maxMs) } };
        query = undefined;
      } else if (verb === 'close') {
        await close();
      }
      process.send({ reply }, () => { if (verb === 'close') process.disconnect(); });
    } catch (error) {
      process.send({ error: error.message });
    }
  });
}

function rpc(child, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error(`Server ${message.verb} timed out`)), timeoutMs);
    const receive = ({ reply, error }) => finish(error && Error(error), reply);
    const ended = () => finish(Error('Scene benchmark server exited'));
    function finish(error, reply) {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', ended);
      if (error) reject(error);
      else resolve(reply);
    }
    child.once('message', receive);
    child.once('exit', ended);
    child.send(message, (error) => { if (error) finish(error); });
  });
}

function client(serverInfo, id, token, window, fail, expectedNpcs, expectedPeers, compact) {
  const decode = sceneDecoder();
  const { port, build, spawn: joinPose } = serverInfo;
  const socket = net.createConnection({ port, host });
  socket.setEncoding('utf8');
  socket.setNoDelay(true);
  const ready = Promise.withResolvers();
  const stats = { sceneUp: 0, sceneDown: 0, otherUp: 0, otherDown: 0, missed: 0, responses: 0, maxFrameBytes: 0, rtts: [] };
  let buf = '', spawn, pending, closing, moveSeq = 0, sceneSeq = 0;
  const send = (message, bucket) => {
    const line = JSON.stringify(message) + '\n';
    if (bucket) stats[bucket] += Buffer.byteLength(line);
    socket.write(line);
  };
  const error = (reason) => {
    if (closing) return;
    const err = Error(`${id}: ${reason.message}`);
    ready.reject(err);
    pending?.done?.reject(err);
    fail(err);
  };
  socket.on('error', error);
  socket.once('close', () => error(Error('unexpected TCP close')));
  socket.once('connect', () => send({ type: 'join', v: 1, build, id, token, delta: true, ...(compact && {npcDelta:1}), ...joinPose }));
  socket.on('data', (chunk) => {
    try {
      buf += chunk;
      if (buf.length > 1024 * 1024) throw Error('TCP receive buffer exceeded 1 MiB');
      let end;
      while ((end = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, end);
        buf = buf.slice(end + 1);
        const raw = JSON.parse(line);
        if (compact && raw.type==='scene' && raw.npcRev===undefined) throw Error('Server did not negotiate NPC deltas');
        const frame = decode(raw);
        const bytes = Buffer.byteLength(line) + 1;
        const now = performance.now();
        if (frame.type === 'welcome') {
          spawn = frame.spawn;
          if (frame.build !== build || frame.id !== id || spawn?.level !== 'l01_escape') throw Error('invalid welcome');
          ready.resolve();
        } else if (frame.type === 'scene') {
          if (!pending || frame.rows?.length !== expectedNpcs || !Array.isArray(frame.peers) ||
              frame.peers.length > expectedPeers || (pending.measured && frame.peers.length !== expectedPeers))
            throw Error('unexpected scene reply or interest count');
          if (pending.measured) {
            stats.sceneDown += bytes;
            stats.responses++;
            stats.maxFrameBytes = Math.max(stats.maxFrameBytes, bytes);
            stats.rtts.push(now - pending.at);
          }
          pending.done?.resolve();
          pending = undefined;
        } else if (frame.type === 'error' || frame.type === 'correction') {
          throw Error(frame.code ?? frame.type);
        } else if (now >= window.start && now < window.end) stats.otherDown += bytes;
      }
    } catch (reason) { error(reason); }
  });
  function request(measured, done) {
    if (pending) { stats.missed++; return; }
    pending = { at: performance.now(), measured, done };
    send({ type: 'scene', seq: ++sceneSeq, inventory: idle, actions: [] }, measured ? 'sceneUp' : undefined);
  }
  return { id, ready: ready.promise, stats,
    warm() {
      const done = Promise.withResolvers();
      request(false, done);
      return done.promise;
    },
    request: () => request(true),
    waiting: () => pending,
    move() {
      const seq = ++moveSeq;
      const x = spawn.x + (seq % 2 ? 0.15 : -0.15);
      send({ type: 'move', seq, x, y: spawn.y, z: spawn.z, yaw: spawn.yaw, flags: 4 }, 'otherUp');
    },
    close() { closing = true; socket.destroy(); },
  };
}

const traffic = ['sceneUp', 'sceneDown', 'otherUp', 'otherDown'];
function rates(stats, seconds) {
  return Object.fromEntries([...traffic.map((key) => [key + 'Bps', round(stats[key] / seconds)]),
    ['totalUpBps', round((stats.sceneUp + stats.otherUp) / seconds)],
    ['totalDownBps', round((stats.sceneDown + stats.otherDown) / seconds)]]);
}

async function runPhase({ clients, npcs, seconds, revision, compact }, intervalMs) {
  const accounts = Object.fromEntries(Array.from({ length: clients }, (_, index) =>
    [`scene_${String(index).padStart(3, '0')}`, randomBytes(32).toString('hex')]));
  const args = ['--fixture-server', ...(revision ? [revision] : [])];
  const child = fork(fileURLToPath(import.meta.url), args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [] });
  const bots = [], window = { start: Infinity, end: Infinity };
  let failure;
  const fail = (error) => { failure ??= error; };
  child.on('error', fail);
  const expectedNpcs = Math.min(npcs, npcLimit), expectedPeers = Math.min(clients - 1, peerLimit);
  async function waitFor(task) {
    const cancellation = new AbortController();
    try {
      return await Promise.race([task, sleep(timeoutMs, undefined, { signal: cancellation.signal })
        .then(() => { throw failure ?? Error('Scene clients timed out'); })]);
    } finally { cancellation.abort(); }
  }
  try {
    const info = await rpc(child, { verb: 'start', accounts, npcs });
    for (const [id, token] of Object.entries(accounts)) bots.push(client(info, id, token, window, fail, expectedNpcs, expectedPeers, compact));
    await waitFor(Promise.all(bots.map((bot) => bot.ready)));
    await waitFor(Promise.all(bots.map((bot) => bot.warm())));
    await rpc(child, { verb: 'begin' });
    window.start = performance.now();
    window.end = window.start + seconds * 1000;
    for (const [i, bot] of bots.entries()) {
      bot.nextScene = window.start + i / clients * intervalMs;
      bot.nextMove = window.start + i / clients * clientMoveMs;
    }
    while (performance.now() < window.end) {
      if (failure) throw failure;
      const now = performance.now();
      for (const bot of bots) {
        if (now >= bot.nextMove) {
          bot.move();
          bot.nextMove += (1 + Math.floor((now - bot.nextMove) / clientMoveMs)) * clientMoveMs;
        }
        if (now >= bot.nextScene) {
          const skipped = Math.floor((now - bot.nextScene) / intervalMs);
          bot.stats.missed += skipped;
          bot.request();
          bot.nextScene += (1 + skipped) * intervalMs;
        }
      }
      await sleep(4);
    }
    for (const bot of bots) {
      if (bot.nextScene < window.end) bot.stats.missed += Math.ceil((window.end - bot.nextScene) / intervalMs);
    }
    const drainDeadline = performance.now() + timeoutMs;
    while (bots.some((bot) => bot.waiting())) {
      if (failure || performance.now() >= drainDeadline) throw failure ?? Error('Scene replies did not drain');
      await sleep(4);
    }
    const server = await rpc(child, { verb: 'end' });
    if (failure || server.online !== clients || server.rejected || bots.some(({ stats }) => !stats.responses))
      throw failure ?? Error('Incomplete scene traffic');
    const total = Object.fromEntries(traffic.map((key) => [key, bots.reduce((sum, { stats }) => sum + stats[key], 0)]));
    const samples = bots.flatMap(({ stats }) => stats.rtts).sort((a, b) => a - b);
    const aggregate = { ...rates(total, seconds), responses: samples.length, requestsPerClientPerSecond: round(samples.length / clients / seconds),
      missedCadenceSlots: bots.reduce((sum, { stats }) => sum + stats.missed, 0),
      maxSceneFrameBytes: Math.max(...bots.map(({ stats }) => stats.maxFrameBytes)),
      rttP95Ms: round(samples[Math.ceil(samples.length * 0.95) - 1]), rttMaxMs: round(samples.at(-1)) };
    return { intervalMs, expectedNpcs, expectedPeers, server: { ...server, version: info.version, build: info.build }, aggregate,
      meanPerClient: rates(total, seconds * clients),
      byClient: bots.map(({ id, stats }) => ({ id, responses: stats.responses, missedCadenceSlots: stats.missed, ...rates(stats, seconds) })) };
  } finally {
    for (const bot of bots) bot.close();
    if (child.connected) {
      try { await rpc(child, { verb: 'close' }); } catch { child.kill(); }
    }
  }
}

export async function runSceneLoad({ clients = 48, npcs = 160, seconds = 6, ref, compact = false } = {}) {
  for (const [name, value, min, max] of [['clients', clients, 2, 64], ['npcs', npcs, 1, 256], ['seconds', seconds, 1, 30]]) {
    if (!Number.isInteger(value) || value < min || value > max) throw Error(`${name} must be an integer in ${min}–${max}`);
  }
  if (ref !== undefined && (typeof ref !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref))) throw Error('Invalid Git ref');
  const revision = ref && git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const phases = [];
  for (const intervalMs of intervals) phases.push(await runPhase({ clients, npcs, seconds, revision, compact }, intervalMs));
  return { clients, npcs, seconds, compact, ...(revision && { revision }), workerSampleMs, clientMoveMs, phases,
    sceneDownBpsRatio: round(phases[1].aggregate.sceneDownBps / phases[0].aggregate.sceneDownBps) };
}

if (import.meta.main) {
  if (fixture) await fixtureServer(process.argv[3]);
  else {
    try {
      const { values } = parseArgs({ options: { clients: { type: 'string' }, npcs: { type: 'string' },
        seconds: { type: 'string' }, compact: {type:'boolean'}, ref: { type: 'string' } } });
      const options = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, key === 'ref' || key === 'compact' ? value : Number(value)]));
      console.log(JSON.stringify(await runSceneLoad(options), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
