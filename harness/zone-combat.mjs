import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from '../client/session.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { destination } from '../src/travel.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';

const host = '127.0.0.1';
const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const levels = [cordon, garbage];
const inventory = { weapon: 'none', hp: 1, loaded: 0, reserve: 0 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const zoneCombatSpawns = Object.freeze({
  traveller: Object.freeze({ level: cordon, x: 28.68, y: 16.52, z: 680, yaw: 1.57 }),
  observer: Object.freeze({ level: cordon, x: 28.68, y: 16.52, z: 677.5, yaw: -1.57 }),
});

function readFrame(directory, file, limit) {
  let text;
  try { text = readFileSync(join(directory, file), 'utf8'); }
  catch (error) { if (['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) return; throw error; }
  if (text.length > limit || !text.endsWith('\nEND\n')) return;
  return text.slice(0, -5).split('\n');
}

function targets(directory) {
  const frame = readFrame(directory, 'targets.txt', 4096);
  if (!frame) return;
  const [header, ...body] = frame;
  const revision = Number(header);
  assert.ok(/^\d+$/.test(header) && Number.isSafeInteger(revision) && revision > 0);
  assert.equal(body.pop(), 'strike-origin 1');
  assert.ok(body.length <= 32);
  const rows = body.map((line) => {
    const [key, ...coords] = line.split(' ');
    const [x, y, z] = coords.map(Number);
    assert.ok(/^[a-f0-9]{32}$/.test(key) && coords.length === 3 && coords.every((value) => /^-?\d+\.\d{4}$/.test(value)));
    return { key, x, y, z };
  });
  return { revision, rows };
}

// Real server/session path. Live callers pass their disposable worker directories.
// The only writer to worker mailboxes is the separate fixture below.
export async function runZoneCombat({ server, profiles, workerDirs, disposable, signal, build = PLAYTEST,
  timeoutMs = 4000, transferTimeoutMs = 150_000, hitTimeoutMs = 30_000, onVisit, onArrival, rollback = false,
  restartServer, strict = false,
} = {}) {
  if (disposable !== true || typeof server?.getPlayers !== 'function' || !Number.isInteger(server.port) || server.port < 1 || server.port > 65535 ||
      !profiles?.traveller?.id || !profiles?.observer?.id || profiles.traveller.id === profiles.observer.id ||
      Object.values(profiles).some((profile) => profile.host !== undefined && profile.host !== host) ||
      !levels.every((level) => typeof workerDirs?.[level] === 'string' && workerDirs[level]) || workerDirs[cordon] === workerDirs[garbage])
    throw Error('Zone combat needs two disjoint disposable loopback accounts and worker directories');
  for (const value of [timeoutMs, transferTimeoutMs, hitTimeoutMs])
    if (!Number.isSafeInteger(value) || value < 500 || value > 180_000) throw RangeError('Invalid zone combat timeout');
  const report = { transfers: [], strikes: [], isolation: [], rollback: false,
    returnRollback: false, rejoin: false, restart: false, cleanup: false };
  const peers = new Map();
  let fault;
  const roster = () => new Set(server.getPlayers().map(({ id }) => id));
  const initial = roster();
  if (initial.size) throw Error('Zone combat needs a dedicated fixture without other clients');

  async function until(label, predicate, bound = timeoutMs) {
    const deadline = performance.now() + bound;
    for (;;) {
      signal?.throwIfAborted();
      if (fault) throw fault;
      const result = predicate();
      if (result) return result;
      if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}`);
      await sleep(20, undefined, { signal });
    }
  }
  function sendScene(peer, strikeAck) {
    peer.session.send({ type: 'scene', seq: ++peer.sequence, restored: true, inventory, actions: [], strikeAck });
  }
  async function scene(peer, strikeAck) {
    const watermark = peer.sceneSerial;
    sendScene(peer, strikeAck);
    await until(`${peer.role} scene in ${peer.pose.level}`, () => peer.sceneSerial > watermark);
    assert.equal(peer.lastScene.down, false);
    return peer.lastScene;
  }
  async function login(role, resume) {
    const { id } = profiles[role];
    const peer = { id, role, sequence: 0, sceneSerial: 0, welcomes: 0 };
    peers.set(role, peer);
    peer.session = connect({ ...profiles[role], host, port: server.port, id, build, liveWorld: true,
      run: `zone-combat-${randomBytes(8).toString('hex')}` }, zoneCombatSpawns[role], (message) => {
      if (message.type === 'error' || message.type === 'correction') throw Error(message.code ?? 'Unexpected movement correction');
      if (message.type === 'welcome') { peer.welcome = message; peer.welcomes++; peer.pose = message.spawn; }
      if (message.type === 'scene') { peer.lastScene = message; peer.sceneSerial++; }
      if (message.type === 'state') peer.state = message;
      if (message.type === 'zone') { peer.zone = message; peer.state = undefined; peer.pose = message.spawn; peer.sequence = 0; }
    }, (error) => { fault ??= Error(`${role}: ${error.message}`); });
    // The session's 10-second read timeout also applies while a destination starts.
    peer.keepalive = setInterval(() => peer.session.send({ type: 'ping' }), 2000);
    await until(`${role} welcome`, () => peer.welcome);
    assert.equal(peer.welcome.id, id);
    assert.ok(peer.welcome.worldId && peer.welcome.characterId && peer.welcome.restored);
    assert.equal(peer.pose.level, resume?.spawn.level ?? cordon);
    if (resume) {
      assert.equal(peer.welcome.characterId, resume.characterId);
      assert.equal(peer.welcome.worldId, resume.worldId);
      assert.ok(distance(peer.pose, resume.spawn) < 0.001, `${role} checkpoint position changed`);
    }
    await inView(peer);
    if (role === 'observer') peer.observing = setInterval(() => sendScene(peer), 150);
    else await scene(peer);
    return peer;
  }
  function close(peer) {
    if (!peer) return;
    clearInterval(peer.observing);
    clearInterval(peer.keepalive);
    peer.session.close();
    peers.delete(peer.role);
  }
  const sees = (peer, id) => peer.state?.players.some((row) => row.id === id);
  const inView = (peer) => until(`${peer.role} snapshot in ${peer.pose.level}`, () =>
    peer.state?.players.some((row) => row.id === peer.id && row.level === peer.pose.level), transferTimeoutMs);
  const workerFrame = (level) => targets(workerDirs[level]);

  async function registration(peer) {
    await scene(peer);
    peer.mark = await until(`${peer.role} target in ${peer.pose.level}`, () => {
      const frame = workerFrame(peer.pose.level);
      const rows = frame?.rows.filter((row) => distance(row, peer.pose) < 0.05) ?? [];
      assert.ok(rows.length <= 1, 'Ambiguous combat staging positions');
      return rows[0] && { ...rows[0], revision: frame.revision, level: peer.pose.level };
    });
    return peer.mark;
  }
  const departed = (mark) => until(`retired ${mark.level} target`, () => {
    const frame = workerFrame(mark.level);
    return frame && frame.revision > mark.revision && !frame.rows.some(({ key }) => key === mark.key);
  });

  async function verifyStrikes(mark, hits) {
    if (!hits?.length) return;
    await until(`${mark.level} worker provenance for delivered strikes`, () => {
      const frame = readFrame(workerDirs[mark.level], 'attacks.txt', 16384);
      return frame && hits.every((hit) => frame.some((line) => {
        const [seq, key, source, power, type, x, y, z, revision] = line.split(' ');
        return +seq === hit.seq && key === mark.key && +source === hit.source && +power === hit.power &&
          +type === hit.type && [x, y, z].every((value, i) => +value === hit.direction[i]) && /^[1-9]\d*$/.test(revision);
      }));
    });
  }

  async function strike(peer, mark, label, acknowledge = false) {
    const expected = await onVisit?.({ phase: label, level: mark.level, pose: peer.pose, signal });
    const deadline = performance.now() + hitTimeoutMs;
    for (;;) {
      const frame = await scene(peer);
      const hits = frame.strikes ?? [];
      await verifyStrikes(mark, hits);
      const match = hits.find((hit) => !expected || (hit.seq === expected.seq && hit.source === expected.source));
      if (match) {
        if (strict) assert.deepEqual(hits, [match], `Unexpected strike in ${label}`);
        if (expected?.section) assert.deepEqual(frame.rows.map(({ id, section }) => [id, section]), [['77', expected.section]]);
        report.strikes.push({ label, level: mark.level, seq: match.seq, source: match.source });
        if (acknowledge) {
          const after = await scene(peer, match.seq);
          assert.ok(!after.strikes?.some((hit) => hit.seq === match.seq), 'Acknowledged strike replayed');
        }
        return match;
      }
      if (performance.now() >= deadline) throw Error(`No ${label} strike in ${mark.level}`);
      await sleep(80, undefined, { signal });
    }
  }

  // At least two publications pass after a synthetic late-frame write.
  async function isolated(peer, mark, label) {
    const before = workerFrame(mark.level).revision;
    await until(`${label} mailbox isolation window`, () => workerFrame(mark.level)?.revision >= before + 2);
    const hits = (await scene(peer)).strikes ?? [];
    if (strict) assert.deepEqual(hits, [], label);
    await verifyStrikes(mark, hits);
    report.isolation.push({ label, level: mark.level });
  }

  async function transfer(peer, observer, mark, level, accepted) {
    const origin = peer.pose;
    const from = origin.level;
    const started = performance.now();
    peer.zone = undefined;
    peer.session.send({ type: 'travel', level });
    const response = await until(`${from} to ${level} travel`, () => peer.zone, transferTimeoutMs);
    assert.equal(response.accepted, accepted, `Unexpected ${from} to ${level} result`);
    assert.equal(peer.pose.level, accepted ? level : from);
    if (!accepted) assert.ok(distance(peer.pose, origin) < 0.001, 'Rejected transfer changed the accepted position');
    assert.equal(peer.welcomes, 1, 'Travel unexpectedly reauthenticated');
    await inView(peer);
    await departed(mark);
    await until('Cordon observer visibility after travel', () => sees(observer, peer.id) === (peer.pose.level === cordon));
    await until('Cordon observer target survives another player’s travel', () =>
      workerFrame(cordon)?.rows.some(({ key }) => key === observer.mark.key));
    const next = await registration(peer);
    assert.notEqual(next.key, mark.key);
    report.transfers.push({ from, requested: level, arrived: peer.pose.level, accepted, ms: Math.round(performance.now() - started) });
    return next;
  }

  try {
    let observer = await login('observer');
    await registration(observer);
    let traveller = await login('traveller');
    let mark = await registration(traveller);
    await strike(traveller, mark, 'origin');
    if (strict) assert.deepEqual(observer.lastScene?.strikes ?? [], [], 'Origin hit leaked to observer');
    if (rollback) {
      mark = await transfer(traveller, observer, mark, garbage, false);
      await isolated(traveller, mark, 'failed travel replayed an origin strike');
      report.rollback = true;
      await strike(traveller, mark, 'origin-after-rollback');
    }
    let next = await transfer(traveller, observer, mark, garbage, true);
    await onArrival?.({ from: cordon, to: garbage, signal });
    await isolated(traveller, next, 'foreign origin attack reached Garbage');
    await strike(traveller, next, 'garbage', true);
    if (rollback) {
      next = await transfer(traveller, observer, next, cordon, false);
      await isolated(traveller, next, 'failed return replayed an old Garbage strike');
      report.returnRollback = true;
      await strike(traveller, next, 'garbage-after-rollback');
    }

    const moved = { ...traveller.pose, x: traveller.pose.x + 0.055 };
    traveller.session.send({ type: 'move', seq: 1, ...moved });
    await until('accepted Garbage checkpoint movement', () => traveller.state?.ack === 1);
    traveller.pose = moved;

    const identity = { ...traveller.welcome, spawn: traveller.pose };
    close(traveller);
    await until('Garbage disconnect', () => !roster().has(traveller.id));
    await departed(next);
    traveller = await login('traveller', identity);
    const rejoined = await registration(traveller);
    assert.notEqual(rejoined.key, next.key);
    await isolated(traveller, rejoined, 'old Garbage attack survived reconnect');
    report.rejoin = true;
    await strike(traveller, rejoined, 'garbage-after-rejoin');
    next = rejoined;

    if (restartServer) {
      const oldServer = server;
      const observerIdentity = observer.welcome;
      close(traveller);
      close(observer);
      await until('both clients leave before restart', () => roster().size === 0);
      await departed(next);
      server = await restartServer({ server: oldServer, signal });
      assert.ok(server && server !== oldServer && typeof server.getPlayers === 'function', 'Restart did not replace the server');
      observer = await login('observer', observerIdentity);
      await registration(observer);
      traveller = await login('traveller', identity);
      mark = await registration(traveller);
      assert.notEqual(mark.key, next.key);
      assert.ok(mark.revision > next.revision, 'Reopened worker target revision rewound');
      await isolated(traveller, mark, 'old Garbage attack survived checkpoint restart');
      report.restart = true;
      await strike(traveller, mark, 'garbage-after-restart', true);
      next = mark;
    }

    mark = await transfer(traveller, observer, next, cordon, true);
    await onArrival?.({ from: garbage, to: cordon, signal });
    await isolated(traveller, mark, 'old Garbage or Cordon attack survived return');
    await strike(traveller, mark, 'cordon-return', true);
    if (strict) assert.deepEqual(observer.lastScene?.strikes ?? [], [], 'Return hit leaked to observer');
    close(traveller);
    close(observer);
    await until('both probe clients leave', () => roster().size === 0);
    await Promise.all([departed(mark), departed(observer.mark)]);
    report.cleanup = true;
    return report;
  } finally {
    for (const peer of peers.values()) close(peer);
  }
}

export async function runZoneCombatFixture({ signal } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zonem-zone-combat-'));
  const database = join(root, 'world.sqlite');
  const profiles = Object.fromEntries(Object.keys(zoneCombatSpawns).map((id) => [id, { id, token: randomBytes(32).toString('hex') }]));
  const accounts = Object.fromEntries(Object.values(profiles).map(({ id, token }) => [id, token]));
  const workerDirs = Object.fromEntries(levels.map((level) => [level, join(root, level)]));
  const sections = { [cordon]: 'sim_default_stalker_2', [garbage]: 'sim_default_bandit_1' };
  const starts = [];
  const strikeSequence = { [cordon]: 0, [garbage]: 1 }; // First Garbage hit collides numerically with the second Cordon hit.
  let server, zones, failGarbage = true, failReturn = false;
  function write(level, name, value) {
    const file = join(workerDirs[level], name);
    writeFileSync(file + '.tmp', value);
    renameSync(file + '.tmp', file);
  }
  async function start() {
    zones = createZones({ async start(level) {
      starts.push(level);
      if (level === garbage && failGarbage) {
        failGarbage = false;
        throw Error('Injected destination startup failure');
      }
      const centre = level === cordon ? zoneCombatSpawns.traveller : destination(zoneCombatSpawns.traveller, garbage);
      let seq = 0;
      const publish = () => write(level, 'population-out.txt', `${++seq}\nn 77 ${centre.x + 2} ${centre.y} ${centre.z} 0 1 s ${sections[level]} actors/stalker_neutral/stalker_neutral_2 actor\nEND\n`);
      publish();
      const simulation = connectSimulation(workerDirs[level], level, { npcCombat: true });
      const timer = setInterval(publish, 225);
      return { simulation, stop() { clearInterval(timer); simulation.close(); } };
    } });
    await zones.ensure(cordon);
    const router = { ...zones, ensure(level) {
      if (level === cordon && failReturn) {
        failReturn = false;
        return Promise.reject(Error('Injected return readiness failure'));
      }
      return zones.ensure(level);
    } };
    server = await startServer({ host, port: 0, dbPath: database, accounts, maxPlayers: 2, playtest: true, zones: router });
    return server;
  }
  const stop = async () => { try { await server?.close(); } finally { await zones?.stop(); } };
  try {
    for (const directory of Object.values(workerDirs)) mkdirSync(directory);
    const db = new DatabaseSync(database);
    try {
      const world = openWorld(db);
      world.checkpoint(Object.entries(zoneCombatSpawns).map(([id, pose]) => ({ characterId: world.character(id).id, pose: { id, ...pose } })));
    } finally { db.close(); }
    await start();
    const result = await runZoneCombat({ server, profiles, workerDirs, disposable: true, signal, strict: true, rollback: true,
      hitTimeoutMs: 1200, transferTimeoutMs: 3000,
      onVisit({ phase, level, pose }) {
        if (phase === 'garbage') failReturn = true;
        const frame = targets(workerDirs[level]);
        const row = frame.rows.find((target) => distance(target, pose) < 0.05);
        assert.ok(row);
        const seq = ++strikeSequence[level];
        const source = level === cordon ? 51 : 52;
        write(level, 'attacks.txt', `${seq} ${row.key} ${source} 0.125 1 1 0 0 ${frame.revision}\nEND\n`);
        return { seq, source, section: sections[level] };
      },
      onArrival({ from, to }) {
        write(to, 'attacks.txt', readFileSync(join(workerDirs[from], 'attacks.txt'), 'utf8'));
      },
      async restartServer() { await stop(); return start(); },
    });
    assert.equal(server.stats().rejected, 0);
    return { ...result, starts };
  } finally {
    try { await stop(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await runZoneCombatFixture(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
