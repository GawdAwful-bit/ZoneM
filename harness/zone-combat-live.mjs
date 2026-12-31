import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { createZones } from '../src/zones.mjs';
import { runZoneCombat, zoneCombatSpawns } from './zone-combat.mjs';

const host = '127.0.0.1';
const levels = ['l01_escape', 'l02_garbage'];
const roles = ['traveller', 'observer'];
const script = fileURLToPath(new URL('./zone-combat-live.script', import.meta.url));
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const between = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const keyPattern = /^[a-f0-9]{32}$/;
const transient = ['ENOENT', 'EACCES', 'EPERM', 'EBUSY'];

function read(path, limit = 8192) {
  try {
    const info = entry(path);
    if (!info?.isFile() || info.size > limit) return;
    const data = readFileSync(path, 'utf8');
    if (data.length <= limit) return data;
  } catch (error) { if (!transient.includes(error.code)) throw error; }
}

export function parseLiveCombatReceipt(text, tag, level, seq) {
  if (typeof text !== 'string' || text.length > 256 || !keyPattern.test(tag) ||
      !levels.includes(level) || !between(seq, 1, 99)) return;
  const fields = /^zone-combat-live-v1 ([a-f0-9]+) (\d+) (\w+) (ready|cleared|error) ([a-f0-9-]+) (\d+) (\d+) (\d+)\nEND\n$/.exec(text);
  if (!fields) return;
  const [, observedTag, sequence, map, state, key, actorId, proxyId, sourceId] = fields;
  const actor = +actorId, proxy = +proxyId, source = +sourceId;
  if (observedTag !== tag || +sequence !== seq || map !== level || !between(actor, 0, 65534) ||
      !between(proxy, 0, 65534) || !between(source, 0, 65534)) return;
  if (state === 'ready' && (!keyPattern.test(key) || !proxy || !source || new Set([actor, proxy, source]).size !== 3)) return;
  if (state === 'cleared' && (key !== '-' || proxy !== 0)) return;
  return { state, key, actor, proxy, source };
}

function targetRows(text) {
  const suffix = '\nstrike-origin 1\nEND\n';
  if (!text?.endsWith(suffix)) return;
  const [header, ...lines] = text.slice(0, -suffix.length).split('\n');
  if (!/^\d+$/.test(header) || lines.length > 32) return;
  const rows = lines.map((line) => {
    const [key, ...coords] = line.split(' ');
    if (!keyPattern.test(key) || coords.length !== 3 || !coords.every((value) => /^-?\d+\.\d{4}$/.test(value))) return;
    const [x, y, z] = coords.map(Number);
    return { key, x, y, z };
  });
  if (rows.every(Boolean) && new Set(rows.map(({ key }) => key)).size === rows.length) return rows;
}

function attacks(text) {
  if (!text?.endsWith('\nEND\n')) return [];
  return text.slice(0, -5).split('\n').flatMap((line) => {
    const [rawSeq, key, rawSource, power, rawType, x, y, z, rev, tail] = line.split(' ');
    if (tail !== undefined || !/^[1-9]\d*$/.test(rev ?? '') || !/^[1-9]\d*$/.test(rawSeq) ||
        !/^\d+$/.test(rawSource) || !keyPattern.test(key) || !between(+rawSource, 0, 65534) ||
        !between(+rawSeq, 1, Number.MAX_SAFE_INTEGER) || !(+power > 0 && +power <= 10) ||
        ![2, 3].includes(+rawType) || Math.abs(Math.hypot(+x, +y, +z) - 1) > 0.05 ||
        ![x, y, z].every((value) => value && Number.isFinite(+value))) return [];
    return [{ seq: +rawSeq, key, source: +rawSource, type: +rawType }];
  });
}

export function matchLiveCombatStrike(text, target, after, otherKeys = []) {
  const observed = attacks(text).filter((hit) => hit.seq > after && hit.source === target.source);
  assert.ok(observed.every((hit) => !otherKeys.includes(hit.key)), 'Fixture hostile hit another active player target');
  return observed.find((hit) => hit.key === target.key);
}

async function waitFor(label, predicate, { signal, timeoutMs = 8000 } = {}) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const value = predicate();
    if (value) return value;
    if (performance.now() >= deadline) throw Error(`Timed out waiting for ${label}`);
    await sleep(35, undefined, { signal });
  }
}

export async function verifyZoneCombatAdmin({ server, profiles, signal, targetFrame }) {
  const peers = [];
  let fault;
  const roster = () => Object.fromEntries(server.getPlayers().map((player) => [player.id, player]));
  const guarded = (predicate) => () => { if (fault) throw fault; return predicate(); };
  try {
    for (const role of roles) {
      const profile = profiles[role];
      const peer = { id: profile.id, received: [], seq: 0 };
      const scene = () => peer.session.send({ type: 'scene', seq: ++peer.seq, restored: true,
        inventory: { hp: 1, weapon: 'none', loaded: 0, reserve: 0 }, actions: [] });
      peer.session = connect({ ...profile, host, port: server.port, build: PLAYTEST, liveWorld: true }, zoneCombatSpawns[role], (message) => {
        if (message.type === 'error') throw Error(message.code);
        if (message.type === 'welcome') { scene(); peer.timer = setInterval(scene, 165); }
        if (message.type === 'playtest') {
          peer.received.push({ god: message.god, noclip: message.noclip });
          peer.session.send({ type: 'playtestAck', request: message.request, ok: true });
        }
      }, (error) => { fault ??= error; });
      peers.push(peer);
    }
    const [traveller, observer] = peers.map(({ id }) => id);
    await waitFor('isolated admin support', guarded(() => peers.every(({ id }) => roster()[id]?.supported)), { signal });
    const before = targetFrame && await waitFor('both admin-probe combat targets', guarded(() => {
      const rows = targetRows(targetFrame());
      return rows?.length === 2 && rows.map(({ key }) => key).sort();
    }), { signal });
    async function apply(id, action, value) {
      assert.equal(server.onPlaytest({ action, id, value }), true);
      await waitFor(`${id} ${action} ${value}`, guarded(() => roster()[id]?.[action] === (value === 'on')), { signal });
    }
    await apply(traveller, 'god', 'on');
    await apply(observer, 'noclip', 'on');
    const active = roster();
    assert.ok(active[traveller].god && !active[traveller].noclip && !active[observer].god && active[observer].noclip);
    await apply(traveller, 'god', 'off');
    await apply(observer, 'noclip', 'off');
    assert.deepEqual(peers[0].received, [{ god: true, noclip: false }, { god: false, noclip: false }]);
    assert.deepEqual(peers[1].received, [{ god: false, noclip: true }, { god: false, noclip: false }]);
    if (before) assert.deepEqual(targetRows(targetFrame())?.map(({ key }) => key).sort(), before);
    return { god: 'traveller', noclip: 'observer', reset: true };
  } finally {
    for (const peer of peers) { clearInterval(peer.timer); peer.session.close(); }
    await waitFor('admin probe departures', () => !server.getPlayers().length, { timeoutMs: 4000 });
  }
}

export function allocateZoneCombatRoot(sourcePath, rootPath) {
  const source = realpathSync(sourcePath);
  if (!entry(join(source, '.zonem-host'))?.isFile() || entry(join(source, '.zonem-host.lock')))
    throw Error('Use a stopped provisioned worker as the source');
  const requested = resolve(rootPath);
  const root = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  const fromSource = relative(source, root);
  if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep)))
    throw Error('Place the fresh run root outside the source worker');
  mkdirSync(root);
  return { source, root };
}

// Same PM ray as the single-worker native-combat probe. Only aim at this
// disposable test's actual animal. Never synthesize its retaliation.
export function provokeFixture(simulation, pose, source, now) {
  const animal = simulation.view(pose, now).find(row => row.id.startsWith('e' + source + '_'));
  if (!animal || animal.kind !== 'm' || animal.section !== 'dog_weak' || !(animal.hp > 0.86)) return false;
  const dx = animal.x-pose.x, dy = animal.y+0.5-(pose.y+1.5), dz = animal.z-pose.z;
  const d = Math.hypot(dx, dy, dz);
  if (!(d > 1 && d < 30)) return false;
  const shooter = { ...pose, id:'traveller', yaw:Math.atan2(-dx,dz) };
  const shot = { id:'wpn_pm', ray:[pose.x,pose.y+1.5,pose.z,dx/d,dy/d,dz/d] };
  const contact = simulation.captureShot(shooter, shot, now);
  if (contact?.authority?.target !== animal.id) return false;
  simulation.shoot(shooter, shot, now, undefined, contact);
  return true;
}

export async function runZoneCombatLive({ live, source: sourcePath, root: rootPath, spawn, signal } = {}) {
  if (live !== true || !sourcePath || !rootPath) throw Error('Use --live --source STOPPED_WORKER --root NEW_DIRECTORY [--spawn STOCK_ALL_SPAWN]');
  if (process.platform !== 'win32') throw Error('The native zone combat probe requires Windows');
  signal?.throwIfAborted();
  const { source, root } = allocateZoneCombatRoot(sourcePath, rootPath);
  const database = join(root, 'world.sqlite');
  const tag = randomBytes(16).toString('hex');
  const accounts = Object.fromEntries(roles.map((role) => [role, randomBytes(32).toString('hex')]));
  const transport = createCertificate(host);
  const profiles = Object.fromEntries(roles.map((id) => [id, { id, token: accounts[id], secure: true, caPem: transport.cert }]));
  const report = { version: 1, ok: false, nativeHits: [], stops: {} };
  const games = {}, workerDirs = {}, simulations = {};
  const encounter = new AbortController();
  const combatSignal = signal ? AbortSignal.any([signal, encounter.signal]) : encounter.signal;
  let server, zones, encounterTask;
  const sequence = Object.fromEntries(levels.map((level) => [level, 0]));
  const mailbox = (level, name) => read(join(workerDirs[level], name), name === 'population-out.txt' ? 2 * 1024 * 1024 : 16384);

  async function command(level, action, key, proxy, commandSignal) {
    const seq = ++sequence[level];
    const file = join(workerDirs[level], 'zone-combat-live-in.txt');
    writeFileSync(file + '.next', `${tag} ${seq} ${action} ${key} ${proxy}\n`, { flag: 'wx' });
    await waitFor('probe command mailbox', () => {
      try { renameSync(file + '.next', file); return true; }
      catch (error) { if (!transient.includes(error.code)) throw error; }
    }, { signal: commandSignal });
    return seq;
  }
  function receipt(level, seq) {
    const observed = parseLiveCombatReceipt(mailbox(level, 'zone-combat-live-out.txt'), tag, level, seq);
    if (observed?.state === 'error') throw Error(`Native ${level} combat hook reported an error`);
    return observed;
  }

  async function captureVisit({ phase, level, pose }) {
    assert.ok(server.getPlayers().every(({ god, noclip }) => !god && !noclip), 'Playtest powers leaked into combat');
    const target = await waitFor(`${phase} combat proxy`, () => {
      const rows = targetRows(mailbox(level, 'targets.txt'));
      const selected = rows?.filter((row) => Math.hypot(row.x - pose.x, row.y - pose.y, row.z - pose.z) < 0.05) ?? [];
      assert.ok(selected.length <= 1);
      if (!selected.length) return;
      const { key } = selected[0];
      const status = mailbox(level, 'target-status.txt')?.split('\n').find((line) => line.startsWith(key + ' '));
      const [, id, ready, delta] = status?.split(' ') ?? [];
      if (ready === 'true' && between(+id, 1, 65534) && +delta <= 0.65) return { key, id: +id, other: rows.filter((row) => row.key !== key).map((row) => row.key) };
    }, { signal: combatSignal, timeoutMs: 12_000 });
    // A wounded dog may leave the crossing before the visitor returns.
    // Retire only our own fixture and require a new native attack on each visit.
    if (sequence[level] > 0) {
      const prior = await command(level, 'clear', '-', 0, combatSignal);
      await waitFor(level + ' previous fixture release',
        () => receipt(level, prior)?.state === 'cleared', { signal: combatSignal, timeoutMs: 18_000 });
    }
    const floor = Math.max(0, ...attacks(mailbox(level, 'attacks.txt')).map(({ seq }) => seq));
    const seq = await command(level, 'fight', target.key, target.id, combatSignal);
    const native = await waitFor(`${phase} native encounter binding`, () => receipt(level, seq), { signal: combatSignal, timeoutMs: 20_000 });
    assert.equal(native.state, 'ready');
    assert.equal(native.proxy, target.id);
    assert.equal(native.key, target.key);
    let attempted = false;
    const hit = await waitFor(`${phase} native dog hit`, () => {
      const population = mailbox(level, 'population-out.txt');
      if (!population?.endsWith('\nEND\n')) return;
      assert.ok(!population.includes(`\nn e${native.proxy}_`) && !population.includes(`\nn e${native.actor}_`), 'Private actor or combat proxy entered the population stream');
      if (!population.includes(`\nn e${native.source}_`)) return;
      const strike = matchLiveCombatStrike(mailbox(level, 'attacks.txt'), native, floor, target.other);
      if (!strike && !attempted) attempted = provokeFixture(simulations[level],pose,native.source,performance.now());
      return strike;
    }, { signal: combatSignal, timeoutMs: 30_000 });
    report.nativeHits.push({ phase, level, attempted, seq: hit.seq, source: hit.source, proxy: native.proxy, type: hit.type });
    return { seq: hit.seq, source: hit.source };
  }

  function onVisit(visit) {
    // Return before the connector's target lease expires. The TCP probe keeps
    // polling scenes while the native hook brings its attacker online.
    let hit;
    encounterTask = captureVisit(visit).then((result) => { hit = result; }, (error) => encounter.abort(error));
    return { get seq() { return hit?.seq; }, get source() { return hit?.source; } };
  }

  try {
    for (const level of levels) {
      signal?.throwIfAborted();
      if (entry(join(source, '.zonem-host.lock'))) throw Error('The source worker opened during provisioning');
      games[level] = provisionWorker(source, join(root, level));
      if (entry(join(source, '.zonem-host.lock'))) throw Error('The source worker opened during provisioning');
      const scripts = join(games[level], 'gamedata', 'scripts');
      workerDirs[level] = join(games[level], 'appdata', 'zonem');
      mkdirSync(scripts, { recursive: true });
      mkdirSync(workerDirs[level], { recursive: true });
      copyFileSync(script, join(scripts, 'zonem_zone_combat_live.script'), constants.COPYFILE_EXCL);
      writeFileSync(join(workerDirs[level], 'zone-combat-live-arm.txt'), `${tag} ${level}\n`, { flag: 'wx' });
    }
    const db = new DatabaseSync(database);
    try {
      const world = openWorld(db);
      world.checkpoint(roles.map((id) => ({ characterId: world.character(id).id, pose: { id, ...zoneCombatSpawns[id] } })));
    } finally { db.close(); }
    zones = createZones({ async start(level) {
      // Match the dedicated npcCombat startup path, including per-peer visibility.
      const worker = await startWorker(games[level], { level, persist: true, spawnPath: spawn, peerVision: true });
      let simulation;
      async function stop() {
        try {
          const seq = await command(level, 'clear', '-', 0);
          await waitFor(`${level} fixture squad release`, () => receipt(level, seq)?.state === 'cleared', { timeoutMs: 18_000 });
          report.stops[level] = { fixtureCleared: true };
        } finally {
          simulation?.close();
          await worker.stop();
          const save = JSON.parse(readFileSync(join(games[level], 'appdata', 'zonem_saves', `zonem-${level}.json`), 'utf8'));
          assert.ok(save.level === level && /^zonem_[a-z0-9_]+_[a-f0-9]{32}$/.test(save.stem) &&
            worker.child.exitCode === 0 && !entry(join(games[level], '.zonem-host.lock')), `Invalid ${level} shutdown receipt`);
          report.stops[level] = { ...report.stops[level], saved: save.stem, exitCode: worker.child.exitCode };
        }
      }
      try {
        simulation = simulations[level] = connectSimulation(worker.dir, level, { npcCombat: true });
        await waitFor(`${level} native population`, () => {
          if (worker.child.exitCode !== null || worker.child.signalCode !== null) throw Error(`${level} worker exited`);
          return simulation.ready();
        }, { signal, timeoutMs: 120_000 });
        return { simulation, stop };
      } catch (error) { try { await stop(); } catch (cleanup) { throw new AggregateError([error, cleanup], error.message); } throw error; }
    } });
    await zones.ensure(levels[0]);
    server = await startServer({ host, port: 0, accounts, transport, maxPlayers: 2, playtest: true, dbPath: database,
      zones, adminItems: {} });
    report.admin = await verifyZoneCombatAdmin({ server, profiles, signal, targetFrame: () => mailbox(levels[0], 'targets.txt') });
    await waitFor('admin probe targets to retire', () => targetRows(mailbox(levels[0], 'targets.txt'))?.length === 0, { signal });
    report.combat = await runZoneCombat({ server, profiles, workerDirs, disposable: true,
      signal: combatSignal, onVisit, hitTimeoutMs: 65_000 });
    assert.ok(levels.every((level) => report.nativeHits.some((hit) => hit.level === level)));
    assert.deepEqual(report.combat.strikes.map(({ label, seq, source }) => [label, seq, source]),
      report.nativeHits.map(({ phase, seq, source }) => [phase, seq, source]));
    assert.equal(server.stats().rejected, 0);
  } catch (error) {
    const reason = combatSignal.aborted && combatSignal.reason instanceof Error ? combatSignal.reason : error;
    report.error = reason.message;
    throw reason;
  } finally {
    encounter.abort();
    await encounterTask;
    try { try { await server?.close(); } finally { await zones?.stop(); } }
    catch (error) {
      report.shutdownError = error.errors?.map((failure) => failure.message) ?? [error.message];
      throw error;
    } finally {
      report.ok = !report.error && !report.shutdownError && levels.every((level) => report.stops[level]?.fixtureCleared && report.stops[level]?.saved);
      writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    }
  }
  return report;
}

if (import.meta.main) {
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error('Zone combat live run interrupted'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' },
      root: { type: 'string' }, spawn: { type: 'string' } } });
    const report = await runZoneCombatLive({ ...values, signal: controller.signal });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
}
