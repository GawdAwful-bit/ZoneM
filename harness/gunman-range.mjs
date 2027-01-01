import { closeSync, copyFileSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { createPopulation } from '../src/population.mjs';
import { connectSimulation } from '../src/simulation.mjs';
import { checkSchedule, copyFixture } from './native-duel.mjs';
import { finishGunmanPose, stageGunmanPose } from './gunman-range-pose.mjs';

const level = 'l01_escape';
const npcId = (row) => Number(/^e(\d{1,5})_\d+$/.exec(row?.id)?.[1]);
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const atHeight = (p, h) => ({ x: p.x, y: p.y+h, z: p.z });
const entry = (file) => lstatSync(file, { throwIfNoEntry: false });
const aimFloor = Math.cos(5 * Math.PI / 180);
const tolerance = (range) => Math.max(2, range * 0.12);
const inBand = (distance, range) => Math.abs(distance - range) <= tolerance(range);

function read(dir, name, max = 16384) {
  try {
    const file = join(dir, name);
    const info = entry(file);
    if (info?.isFile() && info.size > 0 && info.size <= max) return readFileSync(file, 'utf8');
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
  }
}

export function planGunmanRanges(rows, previous, ranges, graph, requestedId, requestedSection) {
  const candidates = rows.filter((row) => row.kind === 's' && row.hp >= 0.85 && row.held && row.target === '-' &&
    (requestedSection ? row.section === requestedSection : requestedId !== undefined || /bandit/i.test(row.section)) &&
    Number.isInteger(npcId(row)) && row.nativeStoryId === undefined && row.scriptStoryId === undefined &&
    (requestedId === undefined || npcId(row) === requestedId) && previous.has(row.id) && distance(row, previous.get(row.id)) <= 0.45);
  for (const npc of candidates.slice(0, 12)) {
    // Search the forward arc first. One bearing for all lanes avoids comparing
    // opposite sides of cover or deliberately presenting a rear blind spot.
    for (let step = 0; step < 13; step++) {
      const offset = (step % 2 ? 1 : -1) * Math.ceil(step / 2) * Math.PI / 18;
      const bearing = npc.yaw + offset;
      const lanes = ranges.map((range) => {
        const point = graph.nearestNode({ x: npc.x - range * Math.sin(bearing), y: npc.y,
          z: npc.z + range * Math.cos(bearing) }, { radius: 1.25, maxVertical: 1.1 });
        if (!point || !inBand(distance(point, npc), range) ||
            !graph.clearShot(atHeight(npc, 1.45), atHeight(point, 1.25)) ||
            !graph.clearShot(atHeight(point, 1.45), atHeight(npc, 1.25))) return;
        return { range, pose: { id: 'range-probe', level, x: point.x, y: point.y, z: point.z, yaw: bearing } };
      });
      if (lanes.every(Boolean)) return { npc, bearing, lanes };
    }
  }
}

const coordinate = /^-?\d+\.\d+$/;
const uint = (value, max) => /^\d+$/.test(value) && +value <= max;
const validPoint = (value) => Array.isArray(value) && value.length === 3 &&
  value.every((n) => Number.isFinite(n) && Math.abs(n) <= 100000);

export function projectTargetPlane({ start, direction, targetRoot, targetBody } = {}) {
  if (![start, direction, targetRoot].every(validPoint) || (targetBody !== undefined && !validPoint(targetBody))) return;
  const [sx, sy, sz] = start, [dx, dy, dz] = direction, [tx, ty, tz] = targetRoot;
  const separation = Math.hypot(tx-sx, tz-sz);
  const norm = Math.hypot(dx, dy, dz);
  if (separation < 0.1 || norm < 0.95 || norm > 1.05) return;
  const nx = (tx-sx)/separation, nz = (tz-sz)/separation;
  const forward = dx*nx + dz*nz;
  if (forward <= 1e-6) return;
  const scale = separation/forward;
  const x = sx+dx*scale, y = sy+dy*scale, z = sz+dz*scale;
  const horizontalOffsetM = (x-tx)*nz - (z-tz)*nx;
  return { point: [x, y, z], horizontalOffsetM, heightAboveRootM: y-ty,
    ...(targetBody && { horizontalFromBodyM: (x-targetBody[0])*nz - (z-targetBody[2])*nx, heightFromBodyM: y-targetBody[1] }) };
}

export function parseGunmanSample(text, source, proxy) {
  if (!text?.endsWith('\nEND\n') || text.length > 16384) return;
  const [line, ...rows] = text.slice(0,-5).split('\n');
  const [header, impactHeader, ...extra] = line.split(' i ');
  if (extra.length || !/^\d+ \d+ \d+ \d+\.\d+ \d+\.\d+ [01] [01] \d+(?: \d+ (?:-1|\d+) \d+ (?:-1|[01]) (?:-1|[01]))?$/.test(header) || rows.length > 64) return;
  const [at, npc, peer, distance, cameraDistance, visible, selected, serial, updates, updateAgeMs, shotStarts, hostile, remembered] = header.split(' ').map(Number);
  if (npc !== source || peer !== proxy || ![at, serial].every(Number.isSafeInteger) || !Number.isFinite(cameraDistance + distance)) return;
  if (updates !== undefined && (![updates, updateAgeMs, shotStarts].every(Number.isSafeInteger) ||
      (updates === 0) !== (updateAgeMs === -1))) return;
  const impactsMeta = impactHeader && /^([01]) (\d+)$/.exec(impactHeader);
  if (impactHeader !== undefined && (!impactsMeta || !Number.isSafeInteger(+impactsMeta[2]))) return;
  const impactSerial = +(impactsMeta?.[2] ?? 0);
  const shotRows = rows.filter((row) => row.startsWith('s '));
  const impactRows = rows.filter((row) => row.startsWith('i '));
  if (shotRows.length + impactRows.length !== rows.length || shotRows.length !== Math.min(32, serial) ||
      impactRows.length !== Math.min(32, impactSerial)) return;
  const bullets = [];
  for (const row of shotRows) {
    const [edge, diagnostics, ...rest] = row.split(' g ');
    const match = /^s (\d+) (\d+) (\d+\.\d+) (\d+\.\d+) (-?\d+\.\d+) ([01]) (wpn_[a-zA-Z0-9_.-]+)$/.exec(edge);
    if (!match || rest.length) return;
    const [, number, time, range, camera, dot, target, weapon] = match;
    const expected = serial - shotRows.length + bullets.length + 1;
    if (+number !== expected || expected < 1 || !Number.isSafeInteger(+time) || +time > at || !Number.isFinite(+range + +camera) || Math.abs(+dot) > 1) return;
    const bullet = { serial: +number, at: +time, range: +range, cameraDistance: +camera, dot: +dot, selected: target === '1', weapon };
    if (diagnostics !== undefined) {
      const [id, weaponId, speed, ...values] = diagnostics.split(' ');
      if (!(id === '-' || uint(id, 0xffffffff)) || !uint(weaponId, 65534) ||
          !(speed === '-' || (coordinate.test(speed) && +speed > 0 && +speed <= 100000)) ||
          ![9, 12].includes(values.length) || values.some((n) => !coordinate.test(n) || Math.abs(+n) > 100000)) return;
      const points = values.map(Number);
      bullet.launch = { bulletId: id === '-' ? null : +id, weaponId: +weaponId, initialSpeed: speed === '-' ? null : +speed,
        start: points.slice(0, 3), direction: points.slice(3, 6), targetRoot: points.slice(6, 9),
        ...(points.length === 12 && { targetBody: points.slice(9) }) };
      bullet.targetPlane = projectTargetPlane(bullet.launch) ?? null;
    }
    bullets.push(bullet);
  }
  const impacts = [];
  for (const row of impactRows) {
    const [, seq, time, attacker, victim, id, weaponId, element, ...position] = row.split(' ');
    const expected = impactSerial - impactRows.length + impacts.length + 1;
    if (!uint(seq, Number.MAX_SAFE_INTEGER) || +seq !== expected || !uint(time, at) ||
        !uint(attacker, 65534) || +attacker !== source || !uint(victim, 65534) || +victim !== proxy ||
        !uint(id, 0xffffffff) || !uint(weaponId, 65534) || !(element === '-1' || uint(element, 65534)) ||
        position.some((n) => !coordinate.test(n)) || !validPoint(position.map(Number))) return;
    impacts.push({ serial: +seq, at: +time, source, target: proxy, bulletId: +id, weaponId: +weaponId, element: +element, position: position.map(Number) });
  }
  return { at, distance, cameraDistance, visible: visible === 1, selected: selected === 1, serial, bullets,
    ...(updates !== undefined && { updates, updateAgeMs, shotStarts, hostile, remembered }),
    ...(impactsMeta && { impactHook: impactsMeta[1] === '1', impactSerial, impacts }) };
}

export function controlledTrialPlan(ranges, repetitions) {
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 3) throw new RangeError('Use one to three repeats');
  return Array.from({ length: repetitions }, (_, repeat) => ranges.map((range, lane) => ({ repeat: repeat + 1, range, lane }))).flat();
}

export function createScheduleGate({ peerVision }) {
  let previous;
  return (sample, status) => {
    const ready = status && !status.pending && (!peerVision || status.light) && Number.isSafeInteger(sample.updates) &&
      sample.updates > 0 && sample.updateAgeMs >= 0 && sample.updateAgeMs <= 500;
    const advancing = ready && previous && sample.at > previous.at && sample.updates > previous.updates;
    previous = ready ? sample : undefined;
    return Boolean(advancing);
  };
}

export async function startControlledWorker(game, options, active, start = startWorker) {
  const flags = { ZONEM_WORKER_ACTIVE_OBJECTS: active ? '1' : '0', ZONEM_WORKER_PEER_SCHEDULE: '0', ZONEM_WORKER_PEER_LIGHT: '0' };
  const previous = Object.fromEntries(Object.keys(flags).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, flags);
    // startWorker supplies its own peer scheduling/light values for the peer profile.
    return await start(game, options);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function workerSchedule(game, options) {
  const logs = join(game, 'appdata', 'logs');
  const head = Buffer.alloc(1024 * 1024);
  let text = '';
  for (const name of readdirSync(logs).filter((file) => file.endsWith('.log')).slice(0, 4)) {
    const fd = openSync(join(logs, name), 'r');
    try { text += head.toString('latin1', 0, readSync(fd, head, 0, head.length, 0)); }
    finally { closeSync(fd); }
  }
  return checkSchedule(text, options);
}

export function gunmanEvidence({ range, source, frames, bullets, strikes, cameraMin = 0 }) {
  const band = frames.filter((frame) => inBand(frame.distance, range));
  const awayFromCamera = ({ cameraDistance }) => cameraDistance >= cameraMin;
  const aimed = bullets.filter((bullet) => bullet.selected && inBand(bullet.range, range) && bullet.dot >= aimFloor && awayFromCamera(bullet));
  const routed = strikes.filter((event) => event.source === source && event.type === 1 &&
    event.frameAgeMs <= 450 && inBand(event.range, range) && awayFromCamera(event));
  // Independent streams have no common projectile ID. Only correlate receipt
  // times, and require the native angle evidence before calling the lane proven.
  const pair = aimed.find((bullet) => routed.some((strike) =>
    strike.observedMs - bullet.observedMs >= -250 && strike.observedMs - bullet.observedMs <= 1250));
  const selected = band.filter((frame) => frame.selected).length;
  const visible = band.filter((frame) => frame.visible).length;
  const outcome = pair ? 'aim-and-routed-hit' : !band.length ? 'no-in-range-samples' : !selected ? 'target-not-selected' :
    !bullets.length ? 'selected-without-projectile' : !aimed.length ? 'no-in-range-aimed-projectile' :
    !routed.length ? 'aimed-without-routed-hit' : 'no-overlapping-evidence';
  return { passed: !!pair, outcome, inRangeSamples: band.length, inCameraScope: band.filter(awayFromCamera).length,
    selected, visible, aimed: aimed.length, routed: routed.length };
}

export function summarizeAimDiagnostics({ range, source, proxy, bullets, impacts, strikes, cameraMin = 0 }) {
  const selected = bullets.filter((bullet) => bullet.selected && inBand(bullet.range, range) && bullet.cameraDistance >= cameraMin);
  const projected = selected.filter((bullet) => bullet.targetPlane);
  const span = (values) => values.length ? { min: Math.min(...values), max: Math.max(...values) } : null;
  const launchById = new Map();
  for (const bullet of bullets) {
    if (bullet.launch?.bulletId == null) continue;
    const key = `${bullet.launch.bulletId}:${bullet.launch.weaponId}`;
    launchById.set(key, launchById.has(key) ? null : bullet);
  }
  const selectedShots = new Set(selected);
  const matches = [];
  for (const impact of impacts) {
    if (impact.source !== source || impact.target !== proxy) continue;
    const bullet = launchById.get(`${impact.bulletId}:${impact.weaponId}`);
    if (!selectedShots.has(bullet) || impact.at < bullet.at) continue;
    const nearbyRoutedStrikeSeqs = strikes.filter((strike) => {
      const delta = strike.observedMs - impact.observedMs;
      return strike.source === source && strike.type === 1 && delta >= -250 && delta <= 1250;
    }).map(({ seq }) => seq);
    matches.push({ shotSerial: bullet.serial, impactSerial: impact.serial, bulletId: impact.bulletId, nearbyRoutedStrikeSeqs });
  }
  return { selectedInRange: selected.length, nativeLaunchSamples: selected.filter(({ launch }) => launch).length,
    projectedSamples: projected.length, bodySamples: projected.filter(({ launch }) => launch.targetBody).length,
    horizontalOffsetM: span(projected.map(({ targetPlane }) => targetPlane.horizontalOffsetM)),
    heightAboveRootM: span(projected.map(({ targetPlane }) => targetPlane.heightAboveRootM)), matches };
}

function proxyAt(dir, pose) {
  const targets = read(dir, 'targets.txt');
  if (!targets?.endsWith('\nEND\n')) return;
  const line = targets.split('\n').find((row) => {
    const [key,x,y,z] = row.split(' ');
    return /^[a-f0-9]{32}$/.test(key) && distance(pose, { x:+x, y:+y, z:+z }) < 0.01;
  });
  const key = line?.split(' ')[0];
  if (!key) return;
  const status = read(dir, 'target-status.txt')?.split('\n').find((row) => row.startsWith(`${key} `));
  const [, id, ready, drift, error, light] = status?.split(' ') ?? [];
  if (ready === 'true' && /^\d{1,5}$/.test(id) && +id < 65535 && +drift <= 0.65) return { key, id: +id, light: light === 'light' };
  return { key, pending: true, error };
}

function populationProbe(dir) {
  let rows;
  const population = createPopulation(level, { project: (next) => (rows = next) });
  return () => {
    const text = read(dir, 'population-out.txt', 2 * 1024 * 1024);
    if (text && population.ingest(text, performance.now())) return rows;
  };
}

async function measure({ worker, link, npc, lane, seconds, cameraMin, trial, signal, controlled, peerVision, poseEpoch }) {
  const { pose, range } = lane;
  const source = npcId(npc);
  let proxy, ack, newest, newestAt, bulletSerial = 0, impactSerial = 0;
  const frames = [], bullets = [], strikes = [], impacts = [];
  const start = performance.now();
  const gate = controlled && createScheduleGate({ peerVision });
  let observedAt, lastSampleAt = -Infinity;
  Object.assign(trial, { pose, target: npc.id, engineId: source, section: npc.section, frames, bullets, strikes, impacts });
  if (controlled) {
    trial.enrollment = { x: npc.x, y: npc.y, z: npc.z, yaw: npc.yaw, hp: npc.hp, weapon: npc.held };
    trial.warmup = { frames: [], discardedStrikes: 0 };
  }
  try {
    while (performance.now() - (observedAt ?? start) < (observedAt === undefined ? 13000 : seconds * 1000)) {
      signal.throwIfAborted();
      if (worker.child.exitCode !== null || worker.child.signalCode !== null) throw Error('Native worker exited');
      const now = performance.now();
      const wasObserving = observedAt !== undefined;
      const incoming = link.defend(pose, now, false, ack) ?? [];
      const status = proxyAt(worker.dir, pose);
      if (status?.pending) trial.lastProxyError = status.error;
      if (!proxy && status && !status.pending) {
        if (status.id === source) throw Error('Native proxy aliased the gunman');
        proxy = trial.proxy = status;
        writeFileSync(join(worker.dir, 'gunman-range-watch.txt'), `${source} ${npc.section} ${proxy.id}\n`, { flag: 'wx' });
      } else if (proxy && status && !status.pending && (status.id !== proxy.id || status.key !== proxy.key)) {
        throw Error('Native proxy changed during the range window');
      }
      const sample = proxy && parseGunmanSample(read(worker.dir, 'gunman-range-sample.txt'), source, proxy.id);
      if (sample && sample.at > lastSampleAt) {
        lastSampleAt = sample.at;
        const { bullets: recent, impacts: recentImpacts = [], ...frame } = sample;
        if (controlled && observedAt === undefined) {
          const probeReady = status && !status.pending;
          trial.warmup.frames.push({ ...frame, proxyReady: !!probeReady, light: !!(probeReady && status.light) });
          bulletSerial = sample.serial;
          impactSerial = sample.impactSerial ?? impactSerial;
          if (gate(sample, status)) {
            observedAt = now;
            trial.readiness = { nativeAt: sample.at, delayMs: Math.round(now-start), updates: sample.updates, light: !!status.light };
          }
        } else {
          observedAt ??= now;
          const observedMs = Math.round(now - observedAt);
          newest = sample;
          newestAt = now;
          frames.push({ ...frame, observedMs, ...(controlled && { proxyReady: !!status && !status.pending, light: !!status?.light }) });
          for (const bullet of recent) {
            if (bullet.serial <= bulletSerial) continue;
            if (bulletSerial + 1 !== bullet.serial) trial.projectileGaps = (trial.projectileGaps ?? 0) + bullet.serial - bulletSerial - 1;
            bulletSerial = bullet.serial;
            if (bullets.length < 512) bullets.push({ ...bullet, observedMs: observedMs - (sample.at - bullet.at) });
            else trial.projectilesTruncated = true;
          }
          for (const impact of recentImpacts) {
            if (impact.serial <= impactSerial) continue;
            if (impactSerial + 1 !== impact.serial) trial.impactGaps = (trial.impactGaps ?? 0) + impact.serial - impactSerial - 1;
            impactSerial = impact.serial;
            if (impacts.length < 512) impacts.push({ ...impact, observedMs: observedMs - (sample.at - impact.at) });
            else trial.impactsTruncated = true;
          }
        }
      }
      for (const hit of incoming) {
        if (hit.seq <= (ack ?? 0)) throw Error('Duplicate acknowledged native strike');
        ack = hit.seq;
        if (!wasObserving || !newest) {
          if (controlled) trial.warmup.discardedStrikes++;
          continue;
        }
        if (strikes.length >= 512) continue;
        strikes.push({ ...hit, observedMs: Math.round(now - observedAt), range: newest.distance,
          cameraDistance: newest.cameraDistance, frameAgeMs: now - newestAt });
      }
      await delay(100, undefined, { signal });
    }
  } finally {
    if (poseEpoch) trial.proxyPose = await finishGunmanPose(worker.dir, poseEpoch, proxy?.id, bullets, signal);
    link.leave(pose.id);
    Object.assign(trial, gunmanEvidence({ range, source, frames, bullets, strikes, cameraMin }));
    trial.aimDiagnostics = summarizeAimDiagnostics({ range, source, proxy: proxy?.id, bullets, impacts, strikes, cameraMin });
    if (controlled && observedAt === undefined) trial.outcome = 'schedule-warmup-unconfirmed';
  }
}

export async function runGunmanRange({ live, source: sourcePath, checkpoint: checkpointPath, root: rootPath, geometry,
  spawn, distances = '12,30,55', seconds = '24', npc, section, 'camera-min': cameraMin = '0', 'peer-vision': peerVision = false,
  controlled = false, repeat = controlled ? '2' : '1', 'active-objects': activeObjects = false, 'proxy-pose': proxyPose = false,
  'proxy-settle': settle = false, 'proxy-baseline': baselineProxy = false } = {}, interrupt) {
  if (baselineProxy && !(proxyPose && controlled && !settle)) throw Error('Use --proxy-baseline with --controlled and --proxy-pose alone');
  if (settle && !(proxyPose && controlled)) throw Error('Use --proxy-settle with --controlled and --proxy-pose');
  if (live !== true || ![sourcePath, checkpointPath, rootPath, geometry, spawn].every((p) => typeof p === 'string' && /^[a-z]:[\\/]/i.test(p)))
    throw Error('Use --live --source STOPPED_WORKER --checkpoint STOPPED_WORKER --root NEW_DIR --geometry CORDON --spawn STOCK_ALL_SPAWN');
  if (process.platform !== 'win32') throw Error('The native range probe requires Windows');
  const ranges = distances.split(',').map(Number);
  if (ranges.length < 2 || ranges.length > 4 || !ranges.every((r, i) => Number.isInteger(r) && r >= 6 && r <= 85 &&
      (!i || r - ranges[i-1] >= 6)) || !Number.isInteger(+seconds) || +seconds < 10 || +seconds > 60 ||
      (npc !== undefined && (!/^\d{1,5}$/.test(npc) || +npc >= 65535))) throw Error('Use two to four ascending ranges 6–85 m, at least 6 m apart, and 10–60 seconds');
  if (!Number.isInteger(+cameraMin) || +cameraMin < 0 || +cameraMin > 1000) throw Error('Use --camera-min 0–1000');
  if (section !== undefined && !/^[a-zA-Z0-9_.-]{1,96}$/.test(section)) throw Error('Use an exact stock NPC section');
  if ((!controlled && (+repeat !== 1 || activeObjects)) || (activeObjects && peerVision))
    throw Error('Repeated or full-active trials require --controlled. Use only one of --peer-vision and --active-objects.');
  const trials = controlledTrialPlan(ranges, +repeat);
  const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe', import.meta.url));
  if (!entry(helper)?.isFile() || process.env.ZONEM_SHOW_WORKER === '1') throw Error('Enable the hidden worker helper');
  const source = realpathSync(sourcePath), checkpoint = realpathSync(checkpointPath);
  const requested = resolve(rootPath);
  const root = join(realpathSync(dirname(requested)), relative(dirname(requested), requested));
  for (const path of [source, checkpoint]) {
    if (!entry(join(path, '.zonem-host'))?.isFile() || entry(join(path, '.zonem-host.lock'))) throw Error('Use stopped provisioned disposable workers');
    const from = relative(path, root);
    if (!from || (!isAbsolute(from) && from !== '..' && !from.startsWith('..'+sep))) throw Error('Put the fresh root outside both inputs');
  }
  interrupt?.throwIfAborted();
  const graph = loadGeometry(geometry, level);
  mkdirSync(root);
  const failure = new AbortController();
  const budgetMs = controlled ? 25000 + trials.length * (175000 + +seconds * 1000) : 780000;
  const signal = AbortSignal.any([failure.signal, AbortSignal.timeout(budgetMs), ...(interrupt ? [interrupt] : [])]);
  const warning = (value) => { if (value.message === 'Could not hide the stock Monolith worker window.') failure.abort(value); };
  const report = { version: 1, passed: false, ranges, seconds: +seconds, cameraMin: +cameraMin, peerVision,
    ...(controlled && { controlled, repetitions: +repeat, activeObjects }), ...(settle && { proxySettle:true }), ...(baselineProxy && { proxyBaseline:true }), trials: [] };
  let plan;
  process.on('warning', warning);
  try {
    for (const { lane, range, repeat: iteration } of trials) {
      signal.throwIfAborted();
      const trial = { range, ...(controlled && { repeat: iteration }) };
      report.trials.push(trial);
      const game = provisionWorker(source, join(root, `range-${range}${controlled ? `-run-${iteration}` : ''}`));
      trial.checkpoint = copyFixture(checkpoint, game);
      if (report.trials.length > 1 && JSON.stringify(trial.checkpoint) !== JSON.stringify(report.trials[0].checkpoint))
        throw Error('Input checkpoint changed across trials');
      const scripts = join(game, 'gamedata', 'scripts');
      mkdirSync(scripts, { recursive: true });
      copyFileSync(new URL('./gunman-range.script', import.meta.url), join(scripts, 'zonem_gunman_range.script'), constants.COPYFILE_EXCL);
      let poseEpoch;
      const options = { level, persist: true, spawnPath: spawn, peerVision, authorizeBoot: ({ epoch }) => {
        if (signal.aborted) return false;
        if (proxyPose) {
          stageGunmanPose(game, epoch, settle, baselineProxy);
          poseEpoch = epoch;
        }
        return true;
      } };
      const worker = controlled ? await startControlledWorker(game, options, activeObjects) : await startWorker(game, options);
      let link;
      try {
        link = connectSimulation(worker.dir, level, { npcCombat: true, targetLimit: 1 });
        const population = populationProbe(worker.dir);
        const deadline = performance.now() + 100000;
        let previous = new Map(), target;
        while (!target && performance.now() < deadline) {
          signal.throwIfAborted();
          if (worker.child.exitCode !== null || worker.child.signalCode !== null) throw Error('Native worker exited during discovery');
          const rows = link.ready() && population();
          if (rows) {
            if (!plan) plan = planGunmanRanges(rows, previous, ranges, graph, npc === undefined ? undefined : +npc, section);
            const pose = plan?.lanes[lane].pose;
            target = pose && rows.find((row) => row.id === plan.npc.id && row.section === plan.npc.section &&
              row.hp >= 0.85 && row.target === '-' && (!controlled || row.held === plan.npc.held) && distance(row, plan.npc) <= tolerance(range)/2 &&
              inBand(distance(row, pose), range) && graph.clearShot(atHeight(row, 1.45), atHeight(pose, 1.25)));
            previous = new Map(rows.map((row) => [row.id, row]));
          }
          if (!target) await delay(250, undefined, { signal });
        }
        if (!target) throw Error(`No matching undistracted stock gunman for the ${range} m lane`);
        report.plan = plan;
        await measure({ worker, link, npc: target, lane: plan.lanes[lane], seconds: +seconds, cameraMin: +cameraMin, trial, signal,
          controlled, peerVision, poseEpoch });
      } catch (error) {
        trial.error = error.message;
        throw error;
      } finally {
        try { link?.close(); }
        finally { await worker.stop(); }
      }
      if (controlled) {
        trial.schedule = workerSchedule(game, { active: activeObjects, peers: peerVision, light: peerVision });
        if (!trial.schedule.matched) {
          trial.passed = false;
          throw Error('Worker log does not confirm the requested scheduling profile');
        }
      }
    }
    report.passed = report.trials.every((trial) => trial.passed);
    if (!report.passed) throw Error('One or more distances lack native aim and routed return-fire evidence');
    return report;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    process.off('warning', warning);
    writeFileSync(join(root, 'gunman-range.json'), JSON.stringify(report, null, 2)+'\n', { flag:'wx' });
  }
}

if (import.meta.main) {
  const controller = new AbortController();
  const stop = () => controller.abort(Error('Interrupted'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' }, checkpoint: { type: 'string' },
      root: { type: 'string' }, geometry: { type: 'string' }, spawn: { type: 'string' }, distances: { type: 'string' },
      seconds: { type: 'string' }, npc: { type: 'string' }, section: { type: 'string' }, 'camera-min': { type: 'string' },
      'peer-vision': { type: 'boolean' }, controlled: { type: 'boolean' }, repeat: { type: 'string' }, 'active-objects': { type: 'boolean' },
      'proxy-pose': { type: 'boolean' }, 'proxy-settle': { type: 'boolean' }, 'proxy-baseline': { type: 'boolean' } } });
    const report = await runGunmanRange(values, controller.signal);
    console.log(JSON.stringify(report.trials.map(({ range, repeat, outcome, aimed, routed }) => ({ range, repeat, outcome, aimed, routed }))));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}
