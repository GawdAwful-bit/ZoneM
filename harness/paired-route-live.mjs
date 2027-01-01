import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openPairedRouteBridgeTrace } from './paired-route.mjs';
import { defaultPair, readPairedRoutePlan } from './paired-route-plan.mjs';
import { parsePairedRouteNative, verifyPairedRouteBridge } from './paired-route-trace.mjs';
import { stageGatedPortalBatch } from './portal-gated-batch.mjs';
import { trackGatedPortalBatch } from './portal-gated-batch-trace.mjs';
import { renderPairedRouteLiveDriver } from './paired-route-live-driver.mjs';

const local = fileURLToPath(new URL('../.local/', import.meta.url));
const observer = new URL('./paired-route.script', import.meta.url);
const roles = ['alpha', 'bravo'];
const cordon = 'l01_escape';
const limit = 2 * 1024 ** 2;
const outbound = { x: 370.99996948, y: 15.15348911, z: -44.10000610 };
const returning = { x: -613.90039062, y: -2.41048360, z: -389.89910889 };
const startPoses = Object.freeze({
  alpha: Object.freeze({ level: cordon, x: 371.73352051, y: 15.15539646, z: -44.78800583, yaw: 1.57 }),
  bravo: Object.freeze({ level: cordon, ...outbound, yaw: 1.57 }),
});
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const drive = (dir, key) => join(dir, `portal-drive-${key}.txt`);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function contains(parent, child) {
  const rel = relative(parent, child);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function directory(parent, name) {
  const path = join(parent, name);
  const old = stat(path);
  if (old && !old.isDirectory()) throw Error('Expected a real disposable directory');
  if (!old) mkdirSync(path);
  return path;
}

function readSmall(path, max = limit) {
  try {
    const info = stat(path);
    if (!info) return '';
    if (!info.isFile() || info.size > max) throw Error('Invalid paired travel evidence file');
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (!['EBUSY', 'ENOENT', 'EPERM'].includes(error.code)) throw error;
    return '';
  }
}

function readTrace(path, ingest) {
  const buffer = Buffer.alloc(4096);
  let offset = 0, remainder = '';
  return () => {
    let fd;
    try {
      const info = stat(path);
      if (!info && !offset) return;
      if (!info?.isFile() || info.size > limit || info.size < offset) throw Error('Invalid paired native trace length');
      if (info.size === offset) return;
      fd = openSync(path, 'r');
      while (offset < info.size) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, info.size - offset), offset);
        if (!count) break;
        offset += count;
        const rows = (remainder + buffer.toString('ascii', 0, count)).split('\n');
        remainder = rows.pop();
        if (remainder.length > 512 || rows.some(row => row.length > 512)) throw Error('Oversized paired native trace line');
        for (const row of rows) ingest(row);
      }
    } catch (error) {
      if (!['EBUSY', 'ENOENT', 'EPERM'].includes(error.code)) throw error;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
}

function pairedObserver(tag, role) {
  const stock = readFileSync(observer, 'utf8').replaceAll('\r\n', '\n');
  const vectorReads = '        local arrival, angles = vector(), vector()\n        packet:r_vec3(arrival)\n        packet:r_vec3(angles)';
  if (!stock.includes(vectorReads)) throw Error('Recheck the paired packet observer adapter');
  return stock.replace(vectorReads, '        local arrival, angles = packet:r_vec3(), packet:r_vec3()')
    .replace('__PAIR_TAG__', tag).replace('__PAIR_ROLE__', role);
}

function archive(path, target, tag) {
  const value = readSmall(path);
  if (!value) return;
  if (!value.split('\n').filter(Boolean).every(row => row.split(' ')[1] === tag)) throw Error('Refusing an unowned paired trace');
  writeFileSync(target, value, { flag: 'wx' });
  unlinkSync(path);
}

export function stagePairedRouteLive({ work, games, disposable = false, audit = join(local, 'portal-batch', 'combined-coverage.json'),
  portalDir = join(local, 'mapdata8'), unpacker = join(local, 'unpacker') } = {}) {
  if (!disposable || !work || !roles.every(role => typeof games?.[role] === 'string')) throw Error('Use two opted-in disposable launcher games');
  const roots = roles.map(role => realpathSync(games[role]));
  work = resolve(work);
  const workParent = realpathSync(join(work, '..'));
  const workPath = join(workParent, relative(join(work, '..'), work));
  if (roots.some((root, i) => !stat(root)?.isDirectory() || contains(root, roots[1 - i]) ||
      contains(root, workPath) || contains(workPath, root))) throw Error('Use separate games and a separate evidence folder');
  const pairedPlan = readPairedRoutePlan({ audit, portalDir, unpacker, routeIds: defaultPair });
  const plan = { ...pairedPlan, legs: pairedPlan.legs.map((leg, index) => ({ ...leg, step: index + 1, target: true })) };
  const peers = roles.map((role, i) => ({ role, root: roots[i] }));
  const installed = new Map();
  let bridge, tag, cleaned = false, running = false, started = false, failure, armed;
  const welcomes = new Map();
  let transfers = 0;
  mkdirSync(workPath);
  const bridgePath = join(workPath, 'bridge.jsonl');

  function cleanup({ archiveTraces = true } = {}) {
    if (cleaned) return;
    if (running || peers.some(peer => peer.dir && stat(join(peer.dir, 'replica.txt')))) throw Error('Close both paired launcher sessions before cleanup');
    bridge?.close();
    cleaned = true;
    const errors = [];
    const attempt = fn => { try { fn(); } catch (error) { errors.push(error); } };
    for (const [path, content] of installed) attempt(() => {
      if (stat(path)?.isFile() && readSmall(path) === content) unlinkSync(path);
      else if (stat(path)) throw Error('Paired sidecar changed after staging');
    });
    for (const peer of peers) {
      if (!peer.ready) continue;
      if (archiveTraces) {
        for (const [type, path] of Object.entries(peer.trace)) attempt(() => archive(path, join(workPath, `${peer.role}-${type}.txt`), tag));
      }
      for (const path of peer.mail) attempt(() => {
        const line = readSmall(path, 512);
        if (line === `${tag}\n` || line.startsWith(`${tag} `)) unlinkSync(path);
      });
    }
    if (errors.length) throw new AggregateError(errors, 'Incomplete paired travel cleanup');
  }

  try {
    const stage = join(workPath, 'stage');
    ({ tag } = stageGatedPortalBatch(stage, plan, defaultPair));
    bridge = openPairedRouteBridgeTrace(bridgePath, tag, { disposable });
    for (const peer of peers) {
      const scripts = directory(directory(peer.root, 'gamedata'), 'scripts');
      peer.dir = directory(directory(peer.root, 'appdata'), 'zonem');
      peer.trace = {
        native: join(peer.dir, `portal-gated-${tag}.txt`), paired: join(peer.dir, `paired-route-${peer.role}.txt`),
      };
      peer.mail = ['arm', 'arm-next', 'halt', 'error', ...[1, 2].flatMap(n => [`reserved-${n}`, `approach-${n}`, `enter-${n}`])].map(key => drive(peer.dir, key));
      if ([join(peer.dir, 'replica.txt'), drive(peer.dir, 'quit'), ...peer.mail, ...Object.values(peer.trace)].some(stat)) {
        throw Error('Paired launcher is active or already contains rehearsal files');
      }
      for (const [name, contents] of [
        ['zonem_paired_route_live_drive.script', renderPairedRouteLiveDriver({ tag, plan }, startPoses[peer.role], outbound, returning)],
        ['zonem_paired_route_live_gate.script', readFileSync(join(stage, 'gamedata', 'scripts', 'zonem_portal_gated_batch.script'), 'utf8')],
        ['zonem_paired_route_live_observer.script', pairedObserver(tag, peer.role)],
      ]) {
        const path = join(scripts, name);
        writeFileSync(path, contents, { flag: 'wx' });
        installed.set(path, contents);
      }
      peer.ready = true;
      peer.track = trackGatedPortalBatch(plan, tag);
      peer.native = readTrace(peer.trace.native, row => peer.track.ingest(row));
      peer.packets = [];
      peer.paired = readTrace(peer.trace.paired, row => {
        const [event] = parsePairedRouteNative(row, tag, peer.role);
        if (event.type === 'actor') peer.actor = event;
        if (event.type === 'packet') peer.packets.push(event);
      });
    }
  } catch (error) {
    try { cleanup({ archiveTraces: false }); }
    catch (cause) { throw new AggregateError([error, cause], 'Paired staging and rollback failed'); }
    throw error;
  }

  function onEvent(role, message) {
    if (cleaned || failure) return;
    try {
      bridge.onEvent(role, message);
      if (['retry', 'outside'].includes(message.type)) throw Error(`${role} left its original bridge session`);
      if (message.type === 'welcome') {
        if (welcomes.has(role) || !message.worldId || !message.spawn || message.spawn.level !== cordon ||
            dist(message.spawn, startPoses[role]) > 0.03 || !Number.isFinite(dist(message.spawn, startPoses[role])) ||
            [...welcomes.values()].some(other => other.worldId !== message.worldId || other.id === message.id)) {
          throw Error('Both initial logins must match the same disposable Cordon world and checkpoints');
        }
        welcomes.set(role, { id: message.id, worldId: message.worldId });
      }
      if (message.type === 'zone') {
        if (!armed || transfers !== armed.index || armed.role !== role || message.accepted !== true || message.spawn?.level !== armed.level) {
          throw Error('Unexpected or rejected paired bridge transfer');
        }
        const destination = plan.legs[armed.leg].arrival;
        if (!['x', 'y', 'z', 'yaw', 'levelVertexId', 'gameVertexId'].every(key => message.spawn[key] === destination[key])) {
          throw Error('Bridge transfer does not match the authored arrival');
        }
        transfers++;
      }
    } catch (error) { failure = error; }
  }

  function poll() {
    if (failure) throw failure;
    for (const peer of peers) {
      const issue = readSmall(drive(peer.dir, 'error'), 512);
      if (issue.startsWith(tag + ' ')) throw Error(`${peer.role} ${issue.trim().slice(tag.length + 1)}`);
      peer.native();
      peer.paired();
      const report = peer.track.report();
      if (report.error) throw Error(`${peer.role} ${report.error}`);
      const permitted = plan.order.slice(0, armed ? armed.index + 1 : 0).filter(entry => entry.role === peer.role).length;
      if (report.completed > permitted || peer.packets.length > permitted ||
          (report.completed === permitted && peer.track.current && peer.track.phase !== 'approach')) {
        throw Error(`Unarmed native departure for ${peer.role}`);
      }
    }
  }

  function views() {
    const text = readSmall(bridgePath);
    if (!text) return;
    try { return verifyPairedRouteBridge(text, tag, { ...plan, order: plan.order.slice(0, transfers) }); }
    catch (error) {
      if (!/^Missing (alpha|bravo) (reunion|separation) view$/.test(error.message)) throw error;
    }
  }

  async function run({ signal, onState, timeoutMs = 120000 } = {}) {
    if (started || cleaned || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000) throw Error('Expected one bounded paired run');
    running = started = true;
    const actions = [];
    async function awaitProof(label, predicate) {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        signal?.throwIfAborted();
        poll();
        const result = predicate();
        if (result) return result;
        await delay(125, undefined, { signal });
      }
      throw Error(`Timed out waiting for ${label}`);
    }
    try {
      await awaitProof('paired source logins, settled checkpoints and mutual visibility', () => welcomes.size === 2 &&
        peers.every(peer => peer.actor?.level === cordon && dist(peer.actor, startPoses[peer.role]) <= 0.65) && views());
      onState?.({ phase: 'ready', transfers });
      for (const [index, next] of plan.order.entries()) {
        signal?.throwIfAborted();
        poll();
        const leg = Math.floor(index / 2);
        armed = { ...next, index, leg };
        const peer = peers.find(item => item.role === next.role);
        const temp = drive(peer.dir, 'arm-next');
        writeFileSync(temp, `${tag} ${leg + 1}\n`, { flag: 'wx' });
        renameSync(temp, drive(peer.dir, 'arm'));
        const proof = await awaitProof(`${next.role} ${next.id} native arrival and paired visibility`, () => {
          const result = peer.track.report().results[leg];
          if (result.status !== 'passed' || transfers !== index + 1 || !peer.packets[leg]) return;
          if (peer.packets[leg].id !== result.id || peer.packets[leg].gvid !== result.packet.gvid ||
              peer.packets[leg].lvid !== result.packet.lvid || dist(peer.packets[leg].destination, result.packet.destination) > 0.015 ||
              !['approach', 'enter'].every(key => readSmall(drive(peer.dir, `${key}-${leg + 1}`), 512) === tag + '\n')) {
            throw Error(`Incomplete corroborating native evidence for ${next.role} ${next.id}`);
          }
          if (views()) return { role: next.role, ...result };
        });
        actions.push(proof);
        onState?.({ phase: 'transfer', transfers, proof });
      }
      const result = { ok: true, actions, bridge: views() };
      writeFileSync(join(workPath, 'report.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      return result;
    } catch (error) {
      for (const peer of peers) {
        try { writeFileSync(drive(peer.dir, 'halt'), tag + '\n', { flag: 'wx' }); }
        catch (cause) { if (cause.code !== 'EEXIST') error = new AggregateError([error, cause], error.message); }
      }
      writeFileSync(join(workPath, 'report.json'), JSON.stringify({ ok: false, actions, error: error.message }, null, 2) + '\n', { flag: 'wx' });
      throw error;
    } finally { running = false; }
  }

  return { startPoses, onEvent, run, cleanup };
}
