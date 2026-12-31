#!/usr/bin/env node
import assert from 'node:assert/strict';
import { EventEmitter, on } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../client/session.mjs';
import { decoder, snapshot } from '../src/replication.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, indexWorld, move, PLAYTEST } from '../src/world.mjs';

const tickMs = 50;
const traceTicks = 100;
const lastTick = 120;
const slowStart = 28;
const slowEnd = 48;
const disconnect = 55;
const reconnect = 70;
const spawn = cordonSpawn(0);
const id = 'replay-mover';
const observerId = 'replay-observer';
const writerHighWaterBytes = 256;
const limits = { frameBytes: 512, writerBytes: 767, downlinkBytes: 4096, uplinkBytes: 1536 };

const profiles = {
  baseline: {},
  jitter: { jitter: true },
  loss: { loss: true },
  slow: { slow: true },
  reconnect: { reconnect: true },
  combined: { jitter: true, loss: true, slow: true, reconnect: true },
};

function random(seed) {
  return (size) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * size);
  };
}

function makeTrace(seed) {
  const next = random(seed);
  let x = 0, z = 0;
  return Array.from({ length: traceTicks }, (_, i) => {
    const dx = next(101) + 90;
    const dz = (i % 40 < 20 ? 1 : -1) * (next(101) + 10);
    if (i < 53 || i >= 69) {
      x += dx;
      z += dz;
    }
    return {
      type: 'move',
      seq: i + 1,
      x: spawn.x + x / 1000 + (i === 18 ? 80 : 0),
      y: spawn.y,
      z: spawn.z + z / 1000,
      yaw: Math.atan2(x, z),
    };
  });
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const round = (n) => Number(n.toFixed(6));
const line = (message) => JSON.stringify(message) + '\n';

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    rms: round(Math.sqrt(sorted.reduce((sum, value) => sum + value ** 2, 0) / (sorted.length || 1))),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0),
    max: round(sorted.at(-1) ?? 0),
  };
}

function player(pose, tick) {
  return { pose, ack: 0, credit: 2, movedAt: tick * tickMs, delta: true };
}

// Partially written frames stay in order. Snapshot generation is skipped while
// the writer needs drain, so the delta baseline only advances for actual sends.
function downlink(delay) {
  let writer = [], transit = [], writerBytes = 0, pendingBytes = 0, needsDrain = false;
  const stats = {
    frames: 0, fullFrames: 0, bytes: 0, skipped: 0, delivered: 0, abandonedFrames: 0,
    maxFrameBytes: 0, peakWriterBytes: 0, peakPendingBytes: 0,
  };
  function measure() {
    stats.peakWriterBytes = Math.max(stats.peakWriterBytes, writerBytes);
    stats.peakPendingBytes = Math.max(stats.peakPendingBytes, pendingBytes);
    assert.ok(writerBytes <= limits.writerBytes && pendingBytes <= limits.downlinkBytes,
      'Snapshot queue exceeded its byte budget');
  }
  return {
    stats,
    send(session, tick, poses, sourceTick) {
      if (needsDrain) {
        stats.skipped++;
        return;
      }
      const raw = snapshot(session, tick, poses);
      const wire = line(raw);
      const bytes = Buffer.byteLength(wire);
      assert.ok(bytes <= limits.frameBytes, 'Snapshot frame exceeded its byte budget');
      stats.frames++;
      stats.fullFrames += Number(raw.type === 'state');
      stats.bytes += bytes;
      stats.maxFrameBytes = Math.max(stats.maxFrameBytes, bytes);
      writer.push({ wire, bytes, remaining: bytes, poses, sourceTick });
      writerBytes += bytes;
      pendingBytes += bytes;
      needsDrain = writerBytes >= writerHighWaterBytes;
      measure();
    },
    poll(tick, capacity, receive) {
      while (writer.length && capacity > 0) {
        const frame = writer[0];
        const written = Math.min(frame.remaining, capacity);
        frame.remaining -= written;
        writerBytes -= written;
        capacity -= written;
        if (frame.remaining) break;
        writer.shift();
        frame.due = Math.max(tick + delay(), transit.at(-1)?.due ?? 0);
        transit.push(frame);
      }
      if (!writerBytes) needsDrain = false;
      while (transit[0]?.due <= tick) {
        const frame = transit.shift();
        pendingBytes -= frame.bytes;
        stats.delivered++;
        receive(frame);
      }
    },
    reset() {
      stats.abandonedFrames += writer.length + transit.length;
      writer = [];
      transit = [];
      writerBytes = pendingBytes = 0;
      needsDrain = false;
    },
    pending: () => writer.length + transit.length,
  };
}

function simulate(trace, seed, profile) {
  const uplinkDelay = random(seed ^ 0x63d83595);
  const downlinkDelay = random(seed ^ 0x57ba57ba);
  const net = downlink(() => profile.jitter ? 2 + downlinkDelay(5) : 0);
  const observer = player({ ...cordonSpawn(1), id: observerId }, 0);
  const observe = decoder(spawn.level);
  let mover = player({ ...spawn, id }, 0);
  let decode = decoder(spawn.level), clientPose = mover.pose, replica = mover.pose;
  let opened = 1, decodedTick = 0, decodedAck = 0, lastSourceTick = 0, observedDeparture = false;
  let savedPose, lastObservedPose;
  let pending = [], pendingBytes = 0, peakPendingBytes = 0, lastDue = 0;
  const inputs = {
    accepted: 0, stale: 0, older: 0, rejected: 0, injectedStale: 0, dropped: 0, offline: 0, abandoned: 0,
  };
  const recoveryMs = { slowReceiver: null, reconnect: null };
  const lifecycle = { departures: 0, returns: 0, resumedPoseErrorM: null };
  const corrections = [], lag = [], aligned = [];

  function queue(message, sourceTick, due) {
    const bytes = Buffer.byteLength(line(message));
    pending.push({ message, sourceTick, due, bytes });
    pendingBytes += bytes;
    peakPendingBytes = Math.max(peakPendingBytes, pendingBytes);
    assert.ok(pendingBytes <= limits.uplinkBytes, 'Movement queue exceeded its byte budget');
  }

  const discardedInputs = (tick) => profile.loss && (tick % 7 === 0 || (tick >= 33 && tick <= 36));
  for (let tick = 1; tick <= lastTick + 8; tick++) {
    if (profile.reconnect && tick === disconnect) {
      inputs.abandoned = pending.length;
      pending = [];
      pendingBytes = 0;
      net.reset();
      savedPose = mover.pose;
      mover = null;
    }
    if (profile.reconnect && tick === reconnect) {
      mover = player(savedPose, tick);
      replica = mover.pose;
      decode = decoder(spawn.level);
      opened = tick;
      decodedAck = lastSourceTick = lastDue = 0;
      lifecycle.resumedPoseErrorM = distance(replica, lastObservedPose);
    }

    if (tick <= trace.length) {
      clientPose = trace[tick - 1];
      if (!mover) inputs.offline++;
      else if (discardedInputs(tick)) inputs.dropped++;
      else {
        const message = { ...clientPose, seq: tick - opened + 1 };
        lastDue = Math.max(lastDue, tick + (profile.jitter ? 2 + uplinkDelay(6) : 0));
        queue(message, tick, lastDue);
        if (profile.loss && tick % 11 === 0 && message.seq > 1) {
          const stale = tick % 22 === 0 ? { ...trace[tick - 2], seq: message.seq - 1 } : message;
          queue(stale, tick, lastDue);
          inputs.injectedStale++;
        }
      }
    }
    while (pending[0]?.due <= tick) {
      const { message, sourceTick, bytes } = pending.shift();
      pendingBytes -= bytes;
      const { pose, ack } = mover;
      const result = move(mover, message, tick * tickMs);
      if (!result) {
        inputs.accepted++;
        lastSourceTick = sourceTick;
        continue;
      }
      assert.equal(mover.pose, pose, 'Rejected move changed the authoritative pose');
      assert.equal(mover.ack, ack, 'Rejected move advanced the acknowledgement');
      if (result === 'STALE_SEQUENCE') {
        inputs.stale++;
        if (message.seq < ack) inputs.older++;
      } else {
        assert.equal(result, 'TOO_FAST');
        inputs.rejected++;
        corrections.push(distance(message, pose));
      }
    }

    if (tick <= lastTick) {
      const visible = indexWorld(mover ? [observer, mover] : [observer]);
      const observed = observe(JSON.parse(line(snapshot(observer, tick, visible(observer.pose))))).players;
      const seen = observed.filter((pose) => pose.id === id);
      assert.equal(seen.length, Number(Boolean(mover)), 'Observer lost or duplicated the mover');
      if (mover) {
        if (observedDeparture) {
          lifecycle.returns++;
          observedDeparture = false;
        }
        lastObservedPose = seen[0];
        net.send(mover, tick, visible(mover.pose), lastSourceTick);
      } else if (!observedDeparture) {
        lifecycle.departures++;
        observedDeparture = true;
      }
    }

    const capacity = profile.slow && tick >= slowStart && tick < slowEnd ? (tick < 38 ? 0 : 16) : Infinity;
    net.poll(tick, capacity, ({ wire, poses, sourceTick }) => {
      const raw = JSON.parse(wire);
      if (!decodedAck && (decodedTick === 0 || decodedTick < opened)) assert.equal(raw.type, 'state');
      const view = decode(raw);
      assert.ok(view.tick > decodedTick && view.ack >= decodedAck, 'Snapshot tick or ack went backwards');
      assert.deepEqual(new Map(view.players.map((pose) => [pose.id, pose])),
        new Map(poses.map((pose) => [pose.id, pose])), 'Decoded snapshot diverged from its send-time world');
      assert.equal(view.players.length, poses.length, 'Decoded snapshot contains duplicate actors');
      replica = view.players.find((pose) => pose.id === id);
      decodedTick = view.tick;
      decodedAck = view.ack;
      assert.equal(view.ack, sourceTick ? sourceTick - opened + 1 : 0);
      if (sourceTick) aligned.push(distance(replica, trace[sourceTick - 1]));
      if (profile.slow && sourceTick >= slowEnd && recoveryMs.slowReceiver === null)
        recoveryMs.slowReceiver = (tick - slowEnd) * tickMs;
      if (profile.reconnect && sourceTick >= reconnect && recoveryMs.reconnect === null)
        recoveryMs.reconnect = (tick - reconnect) * tickMs;
    });
    if (mover && tick <= lastTick) lag.push(distance(clientPose, replica));
  }
  assert.equal(pending.length + net.pending(), 0, 'Replay ended with queued traffic');
  assert.equal(decodedAck, traceTicks - opened + 1, 'Final movement was not acknowledged');
  assert.deepEqual(replica, mover.pose, 'Final decoded pose differs from the server');
  assert.equal(distance(replica, trace.at(-1)), 0, 'Replay did not converge to the final input');
  assert.equal(inputs.rejected, 1, 'The trace must exercise one too-fast correction');
  assert.equal(inputs.stale, inputs.injectedStale, 'Injected stale moves did not exercise stale rejection');
  if (profile.slow) assert.ok(net.stats.skipped > 0, 'Slow receiver did not trigger backpressure');
  assert.equal(recoveryMs.slowReceiver !== null, Boolean(profile.slow), 'Slow receiver did not recover');
  assert.equal(recoveryMs.reconnect !== null, Boolean(profile.reconnect), 'Reconnect did not recover');
  if (profile.reconnect) assert.deepEqual(lifecycle, { departures: 1, returns: 1, resumedPoseErrorM: 0 });
  return {
    inputs,
    lifecycle,
    recoveryMs,
    errorsM: { correction: summarize(corrections), replicaLag: summarize(lag), ackAligned: summarize(aligned) },
    traffic: { ...net.stats, peakUplinkBytes: peakPendingBytes },
    final: { ack: decodedAck, sourceTick: lastSourceTick, pose: replica },
  };
}

function validateSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw Error('Seed must be an unsigned 32-bit integer');
}

export function runReplay(seed = 1) {
  validateSeed(seed);
  const trace = makeTrace(seed);
  return {
    version: 1, seed, tickMs, traceTicks, limits: { ...limits },
    scenarios: Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [name, simulate(trace, seed, profile)])),
  };
}

function openPeer(port, peerId, token, signal) {
  const events = new EventEmitter();
  const messages = on(events, 'message', { signal });
  const session = connect({ port, id: peerId, token, run: 'replay-fixture', build: PLAYTEST }, spawn,
    (message) => events.emit('message', message), (error) => events.emit('error', error));
  return {
    send: session.send,
    async wait(type, matches = () => true) {
      for (;;) {
        const { done, value } = await messages.next();
        if (done) throw Error(`Connection closed while waiting for ${type}`);
        const [message] = value;
        if (message.type === type && matches(message)) return message;
        if (message.type === 'error') throw Error(`Unexpected server error ${message.code} while waiting for ${type}`);
      }
    },
    async close() {
      session.close();
      await messages.return();
    },
  };
}

export async function runLoopback(seed = 1) {
  validateSeed(seed);
  const trace = makeTrace(seed);
  const accounts = { [id]: '1'.repeat(64), [observerId]: '2'.repeat(64) };
  const server = await startServer({ port: 0, accounts, playtest: true, dbPath: ':memory:' });
  const signal = AbortSignal.timeout(8000);
  const peers = [];
  function join(peerId) {
    const peer = openPeer(server.port, peerId, accounts[peerId], signal);
    peers.push(peer);
    return peer;
  }
  const self = (view) => {
    const poses = view.players.filter((p) => p.id === id);
    assert.equal(poses.length, 1, 'Expected exactly one mover');
    return poses[0];
  };
  try {
    const mover = join(id);
    assert.deepEqual((await mover.wait('welcome')).spawn, spawn);
    await mover.wait('state', (view) => view.ack === 0);
    mover.send(trace[0]);
    const accepted = self(await mover.wait('state', (view) => view.ack === 1));
    assert.equal(distance(accepted, trace[0]), 0);

    mover.send({ ...trace[1], seq: 1 });
    assert.equal((await mover.wait('error')).code, 'STALE_SEQUENCE');
    mover.send(trace[18]);
    const correction = await mover.wait('correction');
    assert.deepEqual(correction.pose, accepted);
    assert.deepEqual(self(await mover.wait('state', (view) => view.ack === 1)), accepted);

    const observer = join(observerId);
    await observer.wait('welcome');
    assert.deepEqual(self(await observer.wait('state')), accepted);
    await mover.close();
    await observer.wait('state', (view) => view.players.every((p) => p.id !== id));

    const resumed = join(id);
    assert.deepEqual((await resumed.wait('welcome')).spawn, accepted);
    const initial = await resumed.wait('state');
    assert.equal(initial.ack, 0);
    assert.deepEqual(self(initial), accepted);
    assert.deepEqual(self(await observer.wait('state', (view) => view.players.some((p) => p.id === id))), accepted);
    resumed.send({ ...trace[1], seq: 1 });
    const recovered = self(await resumed.wait('state', (view) => view.ack === 1));
    assert.equal(distance(recovered, trace[1]), 0);
    const { moves, rejected, online } = server.stats();
    assert.deepEqual({ moves, rejected, online }, { moves: 2, rejected: 2, online: 2 });
    return {
      acceptedMoves: moves,
      rejectedMoves: rejected,
      correctionM: round(distance(trace[18], correction.pose)),
      resumedPoseErrorM: round(distance(self(initial), accepted)),
      observerSawDeparture: true,
      observerSawReturn: true,
      resumedAck: 0,
      recoveredAck: 1,
    };
  } finally {
    try {
      await Promise.all(peers.map((peer) => peer.close()));
    } finally {
      await server.close();
    }
  }
}

async function main(args) {
  let seed = 1, loopback = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help') {
      console.log('Usage: node harness/replay.mjs [--seed UINT32] [--simulation-only]');
      return;
    }
    if (arg === '--simulation-only') loopback = false;
    else if (arg === '--seed' && /^\d+$/.test(args[i + 1] ?? '')) seed = Number(args[++i]);
    else throw Error(`Unknown or incomplete option: ${arg}`);
  }
  const report = runReplay(seed);
  if (loopback) report.loopback = await runLoopback(seed);
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`Replay failed: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  }
}
