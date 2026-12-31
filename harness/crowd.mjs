#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { backgroundClient } from './background-client.mjs';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startBridge } from '../client/bridge.mjs';
import { connect } from '../client/session.mjs';
import { prepareGame } from '../launcher/controller.mjs';
import { startServer } from '../src/server.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { sampleWorkerProcess } from './soak.mjs';

const host = '127.0.0.1';
const map = 'l01_escape';
const viewerId = 'crowd-viewer';
const cap = 47;
const maxPeers = 96;
const staleMs = 3000;
const tokenFile = 'crowd-token.txt';
const renderFile = 'crowd-render.txt';
const boundedInt = (value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));

export function readCrowdFrame(text, token) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  if (text.length > 24576) throw Error('Oversized crowd telemetry');
  const [line, timing, ...rows] = text.slice(0, -5).split('\n');
  const [protocol, epoch, ...numbers] = line.split(' ');
  if (epoch !== token) return;
  if (protocol !== 'ZMC1' || !/^[a-f0-9]{32}$/.test(epoch) || numbers.length !== 4 || !numbers.every(boundedInt))
    throw Error('Invalid crowd telemetry header');
  const [seq, frame, engineMs, errors] = numbers.map(Number);
  const [dt, ...durations] = (timing ?? '').split(' ');
  if (dt !== 'dt' || durations.length > 256 || durations.some((value) =>
    !/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)) || Number(value) > 60000))
    throw Error('Invalid crowd timing samples');
  let luaKiB;
  if(rows[0]?.startsWith('heap ')) {
    const raw=rows.shift().slice(5);
    if(!boundedInt(raw) || Number(raw)>=4294967296)throw Error('Invalid Lua heap reading');
    luaKiB=Number(raw);
  }
  let conditions;
  if(rows[0]?.startsWith('conditions ')) {
    const fields=rows.shift().split(' ').slice(1);
    if(fields.length!==6 || fields.slice(0,5).some(x=>!/^[-]?\d+(?:\.\d+)?$/.test(x) || Math.abs(Number(x))>100)
        || !boundedInt(fields[5]) || Number(fields[5])>=1440)throw Error('Invalid native condition reading');
    const [satiety,waterDeprivation,radiation,bleeding,stamina,minute]=fields.map(Number);
    conditions={satiety,waterDeprivation,radiation,bleeding,stamina,minute};
  }
  if (rows.length > 128) throw Error('Too many crowd telemetry rows');
  const ids = new Set();
  const peers = rows.map((row) => {
    const [type, id, ...flags] = row.split(' ');
    if (type !== 'p' || !/^[A-Za-z0-9_-]{1,40}$/.test(id) || ids.has(id) || id === viewerId ||
        flags.length !== 4 || !flags.every((flag) => flag === '0' || flag === '1')) throw Error('Invalid crowd peer row');
    ids.add(id);
    const [expected, root, body, visible] = flags.map(Number);
    if (visible > body || body > root) throw Error('Invalid crowd attachment hierarchy');
    return { id, expected, root, body, visible };
  });
  return { seq, frame, engineMs, errors, durations: durations.map(Number), peers, ...(conditions && {conditions}), ...(luaKiB!==undefined && {luaKiB}) };
}

export function crowdHealth(frame, count, recentRosters) {
  const expected = frame.peers.filter((peer) => peer.expected);
  const deployed = expected.filter((peer) => peer.visible).length;
  const orphaned = frame.peers.filter((peer) => !peer.expected && peer.root).map((peer) => peer.id);
  const missing = expected.filter((peer) => !peer.visible).map((peer) => peer.id);
  const roster = expected.map((peer) => peer.id).sort().join(' ');
  const matches = recentRosters.includes(roster);
  return { ok: frame.errors === 0 && expected.length === count && matches && !missing.length && !orphaned.length,
    expected: expected.length, deployed, matches, missing, orphaned, errors: frame.errors };
}

const timingStats = () => ({ histogram: new Uint32Array(60001), count: 0, sum: 0, max: 0, zero: 0 });

function addTiming(stats, durations) {
  for (const ms of durations) {
    stats.histogram[Math.ceil(ms)]++;
    stats.count++;
    stats.sum += ms;
    stats.max = Math.max(stats.max, ms);
    if (ms === 0) stats.zero++;
  }
}

function timingReport(stats) {
  const { count, zero, max, sum } = stats;
  const percentile = (p) => {
    if (!count) return null;
    let total = 0;
    for (let ms = 0; ms < stats.histogram.length; ms++) {
      total += stats.histogram[ms];
      if (total >= Math.ceil(count * p)) return ms;
    }
  };
  return { samples: count, zero, meanMs: count ? Number((sum / count).toFixed(3)) : null,
    p50MsUpper: percentile(0.5), p95MsUpper: percentile(0.95), p99MsUpper: percentile(0.99), maxMs: max };
}

function inside(parent, path) {
  const sub = relative(parent, path);
  return sub === '' || (sub !== '..' && !sub.startsWith('..' + sep) && !isAbsolute(sub));
}


function walkSimulation(walk, search) {
  let first, body;
  return {
    collect: () => [],
    leave() {},
    view(pose, now) {
      first ??= now;
      const distance = Math.floor((now - first) / 250) * 0.25;
      const rows = [];
      if (walk) rows.push({ id: 'cadence_probe', section: 'sim_default_bandit_0', model: 'actors/stalker_bandit/stalker_bandit1a',
        target: '-', kind: 's', x: -230 + distance, y: -19.94, z: -164, yaw: 0, hp: 1 });
      if (search) {
        body ??= {id:'search_probe',section:'sim_default_bandit_0',model:'actors/stalker_bandit/stalker_bandit1a',
          target:'-',kind:'s',x:pose.x+1,y:pose.y,z:pose.z,yaw:0,hp:0};
        rows.push(body);
      }
      return rows;
    },
  };
}

export function measureWalk(frames) {
  if (frames.length < 60) throw Error('Insufficient NPC walk frames');
  let movingFrames = 0, pausedFrames = 0, stall = 0, worstStallMs = 0;
  for (const [i, row] of frames.entries()) {
    if (row.length !== 3 || !row.every(Number.isFinite)) throw Error('Malformed NPC walk sample');
    const [time, x] = row;
    if (!i) continue;
    const [lastTime, lastX] = frames[i - 1];
    if (time < lastTime) throw Error('NPC walk clock moved backwards');
    if (lastTime <= frames[0][0] + 1300 || time === lastTime) continue;
    movingFrames++;
    if (Math.abs(x - lastX) < 0.001) {
      pausedFrames++;
      stall += time - lastTime;
      worstStallMs = Math.max(worstStallMs, stall);
    } else stall = 0;
  }
  if (!movingFrames || frames.at(-1)[2] - frames[0][2] < 2) throw Error('Missing NPC walk movement');
  return { movingFrames, pausedFrames, worstStallMs };
}

function disposableGame(root, _dir, npcWalk, powers, ownerMenu, busyPm, attachmentSeconds) {
  if (process.platform !== 'win32') throw Error('Monolith crowd runs require Windows');
  const exe = join(root, 'bin', 'AnomalyDX11.exe');
  for (const path of [exe, join(root, 'fsgame.ltx'), join(root, 'gamedata', 'scripts', 'zonem.script'),
    join(root, 'gamedata', 'scripts', 'zonem_render.script')]) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || !inside(root, realpathSync(path)))
      throw Error(`Expected a regular launcher game file at ${path}`);
  }
  const appRoot = /^\s*\$app_data_root\$\s*=([^\r\n]+)/mi.exec(readFileSync(join(root, 'fsgame.ltx'), 'latin1'));
  const fields = appRoot?.[1].split(';', 1)[0].split('|').map((field) => field.trim());
  if (!fields || !/^(?:\.\/?|\.\\)?appdata[\\/]?$/i.test(fields.at(-1)) ||
      (fields.length > 3 && fields.at(-2).toLowerCase() !== '$fs_root$'))
    throw Error('Expected a game-local appdata directory in fsgame.ltx');
  for (const path of [join(root, 'gamedata', 'configs'), join(root, 'appdata', 'zonem_saves'), join(root, 'appdata', 'screenshots')]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && (!entry.isDirectory() || !inside(root, realpathSync(path)))) throw Error(`Unexpected game directory ${path}`);
  }
  const layout = join(root, 'zonem-fs.ltx'), video = join(root, 'appdata', 'zonem-user.ltx');
  for (const path of [layout, video]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw Error(`Unexpected game setting path ${path}`);
  }
  const originalLayout = existsSync(layout) ? readFileSync(layout) : undefined;
  const originalVideo = existsSync(video) ? readFileSync(video) : undefined;
  let boot;
  const instruments = [];
  const renderer = join(root, 'gamedata', 'scripts', 'zonem_render.script');
  function instrument(script, name) {
    const stat = lstatSync(script);
    if (!stat.isFile() || stat.nlink !== 1 || !inside(root, realpathSync(script)))
      throw Error('Use a private, unshared copy of the game scripts');
    const original = readFileSync(script);
    const probe = readFileSync(new URL(name,import.meta.url));
    const instrumented = Buffer.concat([original, Buffer.from('\n'), probe]);
    instruments.push(() => {
      if (!readFileSync(script).equals(instrumented)) throw Error('Script changed during instrumented run');
      writeFileSync(script, original);
    });
    writeFileSync(script, instrumented);
  }
  function restore() {
    const errors = [];
    for (const cleanup of [() => boot?.restore(),
      ...instruments,
      () => originalLayout ? writeFileSync(layout, originalLayout) : rmSync(layout, { force: true }),
      () => originalVideo ? writeFileSync(video, originalVideo) : rmSync(video, { force: true }),
    ]) {
      try { cleanup(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Could not restore launcher test settings');
  }
  try {
    if (attachmentSeconds) instrument(renderer,'./crowd-attachments.script');
    if (busyPm) instrument(join(dirname(renderer), 'zonem.script'), './busy-pm.script');
    if (ownerMenu) instrument(join(dirname(renderer), 'zonem_menu.script'), './owner-menu.script');
    if (npcWalk) instrument(renderer, './npc-walk.script');
    if (powers) {
      instrument(join(dirname(renderer), 'zonem_admin.script'), './owner-flight.script');
      instrument(join(dirname(renderer), 'zonem.script'), './breathing-probe.script');
    }
    boot = prepareGame(root);
    const child = spawn(exe, boot.args, { cwd: root, stdio: 'ignore', windowsHide: true });
    let closed = false;
    const exited = new Promise((done) => {
      let spawnError;
      child.once('error', (error) => { spawnError = error; });
      child.once('close', (code, signal) => { closed = true; done({ code, signal, error: spawnError }); });
    });
    return { child, pid: child.pid, exited, async dispose() {
      if (!closed) child.kill();
      if (!closed && !(await Promise.race([exited.then(() => true), sleep(5000, false, { ref: false })])))
        throw Error('Could not stop the disposable game');
      restore();
    } };
  } catch (error) {
    restore();
    throw error;
  }
}

function openPeer(port, id, token, index, center, fail, rifle) {
  let sceneSequence = 0;
  const angle = index * Math.PI * (3 - Math.sqrt(5));
  const radius = (index < cap ? 4 : 15) + index % 4 * 1.7;
  const peer = { id, ready: false, placed: false, next: 0, at: performance.now(), ack: 0, moved: 0 };
  const session = connect({ host, port, id, token, build: PLAYTEST }, cordonSpawn(0), (msg) => {
    if (msg.type === 'error' || msg.type === 'correction') throw Error(msg.code ?? msg.type);
    if (msg.type !== 'state') return;
    const own = msg.players.find((row) => row.id === id);
    if (!own || own.level !== map) throw Error('Missing synthetic peer pose');
    if (msg.ack !== peer.ack) {
      const change = peer.pending;
      if (!change || change.seq !== msg.ack || own.x !== change.x || own.y !== change.y || own.z !== change.z)
        throw Error('Synthetic move acknowledgement did not match');
      peer.pending = undefined;
      peer.ack = msg.ack;
      peer.moved++;
    }
    peer.position = own;
    peer.at = performance.now();
    peer.ready = true;
  }, (error) => fail(Error(`${id}: ${error.message}`)));
  peer.close = session.close;
  peer.drive = (now, movingSince) => {
    if (now - peer.at > staleMs || (peer.pending && now - peer.pending.at > staleMs))
      return fail(Error(`${id}: synthetic player stream stalled`));
    if (!peer.ready || peer.pending || now < peer.next) return;
    const phase = movingSince === undefined ? angle : angle + (now - movingSince) / 1000 * 0.35;
    const { x, y, z } = peer.position;
    const dx = center.x + radius * Math.cos(phase) - x;
    const dz = center.z + radius * Math.sin(phase) - z;
    const length = Math.hypot(dx, dz);
    peer.next = now + 100;
    if (rifle) session.send({type:'scene',seq:++sceneSequence,inventory:{weapon:'wpn_ak74',loaded:30,reserve:0,hp:0.33},actions:[]});
    if (length <= 0.03) {
      if (!peer.pingAt || now >= peer.pingAt) {
        session.send({type:'ping'});
        peer.pingAt=now+3000;
      }
      peer.placed = true;
      return;
    }
    const fraction = Math.min(length, 0.55) / length;
    const move = { type: 'move', seq: peer.ack + 1, x: x + dx * fraction, y, z: z + dz * fraction,
      yaw: Math.atan2(-dx, dz) };
    peer.pending = { ...move, at: now };
    session.send(move);
  };
  return peer;
}

function startCpuSampling(game, sampleProcess, getPhase) {
  const samples = new Map(), controller = new AbortController();
  let task, previous, unavailable;
  const sample = () => {
    if (task || unavailable) return;
    const label = getPhase();
    task = Promise.resolve().then(() => sampleProcess(game.pid, controller.signal)).then((value) => {
      if (!value) { unavailable = 'Client process counters unavailable'; return; }
      const now = performance.now();
      const phase = samples.get(label) ?? { samples: 0, cpuMs: 0, wallMs: 0, peakWorkingSetBytes: 0, peakPrivateBytes: 0 };
      phase.samples++;
      phase.initialPrivateBytes??=value.privateBytes;
      phase.finalPrivateBytes=value.privateBytes;
      phase.privateDeltaBytes=value.privateBytes-phase.initialPrivateBytes;
      phase.peakWorkingSetBytes = Math.max(phase.peakWorkingSetBytes, value.workingSetBytes);
      phase.peakPrivateBytes = Math.max(phase.peakPrivateBytes, value.privateBytes);
      if (previous?.label === label && value.cpuMs >= previous.cpuMs) {
        phase.cpuMs += value.cpuMs - previous.cpuMs;
        phase.wallMs += now - previous.now;
      }
      previous = { label, now, cpuMs: value.cpuMs };
      samples.set(label, phase);
    }).catch((error) => { if (!controller.signal.aborted) unavailable = error.message; }).finally(() => { task = undefined; });
  };
  const timer = setInterval(sample, 1000);
  sample();
  return async () => {
    clearInterval(timer);
    controller.abort();
    await task;
    return { ...(unavailable && { unavailable }), phases: Object.fromEntries([...samples].map(([key, value]) =>
      [key, { ...value, cpuPct: value.wallMs ? Number((value.cpuMs * 100 / value.wallMs).toFixed(2)) : null }])) };
  };
}

export async function runCrowd(options, { launchGame = disposableGame, sampleProcess = sampleWorkerProcess, signal } = {}) {
  const root = realpathSync(options.game);
  let helper;
  if(options.backgroundServer) {
    if (process.platform!=='win32' || basename(root).toLowerCase()!=='game')
      throw Error('Background tests require a disposable Windows launcher Game directory');
    helper=join(realpathSync(options.backgroundServer),'WorkerWindow.exe');
    const file=lstatSync(helper);
    if(!file.isFile() || !file.size)throw Error('Expected the packaged worker window helper');
  }
  const app = join(root, 'appdata'), dir = join(app, 'zonem');
  const output = resolve(realpathSync(dirname(options.output)), basename(options.output));
  if (inside(dir, output)) throw Error('Place the report outside the game mailbox');
  const reportFd = openSync(output, 'wx');
  const lock = join(root, '.zonem-crowd.lock');
  const token = randomBytes(16).toString('hex');
  const started = performance.now();
  const cohort = Array.from({ length: options.peers }, (_, index) => `crowd-${String(index + 1).padStart(4, '0')}`);
  const ids = new Set(cohort);
  const accounts = Object.fromEntries([viewerId, ...cohort].map((id) => [id, randomBytes(32).toString('hex')]));
  const report = { version: 1, build: PLAYTEST, options, visibleCap: cap, phases: {} };
  const bots = [], recent = [];
  let admin, panel, server, bridge, game, stopCpu, failure, lockOwned, mailboxOwned, disposed, expectExit = false;
  let phase = 'startup', viewer, actor, latest, movingSince, receivedStateAt;
  const fail = (error) => { failure ??= error; };

  function check() {
    signal?.throwIfAborted();
    if (failure) throw failure;
  }

  let observedKits;
  function event(msg) {
    if (options.ownerMenu && msg.type === 'welcome') report.startingPm=msg.pm;
    if (options.ownerMenu && msg.type === 'native') {
      report.firstPm ??= msg.inventory.pm;
      report.lastPm = msg.inventory.pm;
    }
    if (msg.type === 'native') observedKits = msg.inventory.kits?.medkit;
    if (msg.type === 'actor') actor = msg;
    if (msg.type === 'retry' || msg.type === 'outside') fail(Error(`Game client left the crowd session (${msg.type})`));
    if (msg.type !== 'state') return;
    const own = msg.players.find((row) => row.id === viewerId);
    const visible = msg.players.filter((row) => row.id !== viewerId).map((row) => row.id).sort();
    if (!own || own.level !== map || visible.length > cap || new Set(visible).size !== visible.length ||
        visible.some((id) => !ids.has(id))) return fail(Error('Unexpected game client replication roster'));
    viewer = own;
    receivedStateAt = performance.now();
    recent.push({ at: receivedStateAt, roster: visible.join(' ') });
    if (recent.length > 30) recent.shift();
  }

  function poll() {
    check();
    const now = performance.now();
    for (const bot of bots) bot.drive(now, movingSince);
    let text;
    try { text = readFileSync(join(dir, renderFile), 'utf8'); } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
    }
    const next = readCrowdFrame(text, token);
    if (!next || next.seq === latest?.seq) return;
    if (latest && (next.seq < latest.seq || next.frame <= latest.frame || next.engineMs <= latest.engineMs || next.errors < latest.errors))
      throw Error('Crowd telemetry sequence or clock went backwards');
    latest = next;
    report.latest = { seq: next.seq, frame: next.frame, at: now };
    if (next.errors) throw Error(`Game renderer reported ${next.errors} errors`);
    return next;
  }

  function health(frame, count) {
    const now = performance.now();
    return crowdHealth(frame, count, recent.filter((entry) => now - entry.at <= 1200).map((entry) => entry.roster));
  }

  async function settle(label, count, condition = () => true) {
    const until = performance.now() + options.startupMs;
    let stable = 0;
    for (;;) {
      const frame = poll();
      if (frame) {
        report.lastHealth = health(frame, count);
        stable = report.lastHealth.ok && condition() ? stable + 1 : 0;
        if (stable >= 2) return;
      }
      if (performance.now() >= until) throw Error(`Timed out waiting for ${label}`);
      await sleep(25, undefined, { signal });
    }
  }

  async function measure(label, seconds, count) {
    phase = label;
    const timing = timingStats();
    const begin = performance.now(), deadline = begin + seconds * 1000;
    const firstFrame = latest.frame;
    let batches = 0, lastSeq = latest.seq;
    const observed = new Set();
    let heap;
    do {
      const frame = poll();
      const now = performance.now();
      if (now - receivedStateAt > staleMs || now - report.latest.at > staleMs)
        throw Error(`${label} lost live replication or crowd telemetry`);
      if (frame) {
        const state = report.lastHealth = health(frame, count);
        if (!state.ok) throw Error(`${label} attachment health failed at telemetry batch ${frame.seq}`);
        if (frame.seq !== lastSeq + 1) throw Error(`${label} missed crowd telemetry batches (${lastSeq} to ${frame.seq})`);
        for (const row of frame.peers) if (row.expected) observed.add(row.id);
        lastSeq = frame.seq;
        batches++;
        addTiming(timing, frame.durations);
        if(frame.luaKiB!==undefined) {
          heap??={first:frame.luaKiB,peak:frame.luaKiB};
          heap.last=frame.luaKiB;
          heap.peak=Math.max(heap.peak,frame.luaKiB);
        }
        report.phases[label] = { elapsedMs: Math.round(now - begin), batches, engineFrames: frame.frame - firstFrame,
          expectedPerBatch: count, distinctPeers: observed.size, timing: timingReport(timing), ...(heap && {luaKiB:heap}) };
      }
      if (now >= deadline && batches) break;
      await sleep(25, undefined, { signal });
    } while (true);
    if (timing.count === timing.zero || (label === 'crowd' && timing.count < options.minSamples))
      throw Error(`${label} did not collect enough usable frame timing samples`);
  }

  try {
    check();
    closeSync(openSync(lock, 'wx'));
    lockOwned = true;
    if (!existsSync(app)) mkdirSync(app);
    if (!lstatSync(app).isDirectory() || !inside(root, realpathSync(app))) throw Error('Expected game-local appdata');
    if (existsSync(dir)) throw Error('Use a fresh disposable launcher game without an appdata/zonem mailbox');
    mkdirSync(dir);
    mailboxOwned = true;
    writeFileSync(join(dir, tokenFile), token + '\n', { flag: 'wx' });
    if (!options.ownerMenu) writeFileSync(join(dir, 'test.flag'), options.hierarchyOnly?'crowd-only':'', { flag: 'wx' });
    writeFileSync(join(dir, 'replica.txt'), 'client', { flag: 'wx' });

    const adminItems = options.powers || options.ownerMenu ? JSON.parse(readFileSync(new URL('../dedicated/admin-items.json', import.meta.url), 'utf8')) : undefined;
    // Returning characters restore their saved pistol before the first scene.
    let dbPath = ':memory:';
    if (options.ownerMenu) {
      const { DatabaseSync } = await import('node:sqlite');
      const { openWorld } = await import('../src/persistence.mjs');
      dbPath = join(dir, 'fixture.sqlite');
      const db = new DatabaseSync(dbPath);
      try {
        const world = openWorld(db);
        const id = world.character(viewerId).id;
        world.checkpoint([{characterId:id,pose:{id:viewerId,...cordonSpawn(0)}}]);
        world.saveVitals(id,0.99);
        world.ammunition(id);
        db.prepare('UPDATE pm_loadouts SET condition = 0.76 WHERE character_id = ?').run(id);
      } finally { db.close(); }
    }
    server = await startServer({ adminItems, ...((options.npcWalk || options.powers) && { simulation: walkSimulation(options.npcWalk, options.powers) }), host, port: 0, accounts, maxPlayers: cohort.length + 1, dbPath,
      playtest: true, persistCharacters: dbPath !== ':memory:', maxVisible: cap });
    bridge = startBridge(dir, { host, port: server.port, id: viewerId, token: accounts[viewerId],
      build: PLAYTEST, run: token }, { onEvent: event, onError: fail });
    if (options.ownerMenu) {
      const {startAdmin} = await import('../dedicated/admin.mjs');
      const {startOwnerUi} = await import('../dedicated/owner-ui.mjs');
      const local = join(dir, 'ui-fixture');
      mkdirSync(local,{mode:0o700});
      writeFileSync(join(local,'AdminOverlay.cfg'), 'gameFolder='+root+'\nhotkey=F8\n');
      writeFileSync(join(local,'admin-items.json'), JSON.stringify(adminItems));
      admin = startAdmin(local, {bannedFile:join(local,'banned.json'),onPlaytest:server.onPlaytest,getPlayers:server.getPlayers});
      panel = startOwnerUi(local);
    }
    game = await launchGame(root, dir, options.npcWalk, options.powers, options.ownerMenu, options.busyPm,options.attachmentSeconds);
    if(helper) backgroundClient(helper,dirname(root),game.child,{abort:fail});
    game.exited.then(({ code, signal, error }) => {
      if (!expectExit) fail(error ?? Error(`Disposable game exited during ${phase} (${code ?? signal})`));
    });
    stopCpu = startCpuSampling(game, sampleProcess, () => phase);

    if (options.ownerMenu) {
      const end = performance.now() + options.startupMs;
      while (!viewer && performance.now()<end) {
        check();
        await sleep(100,undefined,{signal});
      }
      if (!viewer) throw Error('Missing viewer');
      const deadline = performance.now()+18000;
      while (performance.now()<deadline && !server.getPlayers()[0]?.god) {
        check();
        await sleep(100,undefined,{signal});
      }
      report.readyBeforeProbe = !!server.getPlayers()[0]?.supported;
      writeFileSync(join(dir,'test.flag'), '', { flag:'wx' });
    }
    await settle('baseline viewer telemetry', 0, () => actor?.level === map && !!viewer);
    if (options.ownerMenu) {
      const result = join(dir, 'menu-result.txt');
      const expires = performance.now() + 17000;
      do {
        poll();
        for (const file of ['sync-status','sync-error','pm-restore','medical-restore','native-test']) {
          const path = join(dir, file + '.txt');
          if (existsSync(path)) report[file] = readFileSync(path,'utf8').slice(0,120);
        }
        report.ownerMenu = existsSync(result) ? readFileSync(result, 'utf8').trim() : 'waiting';
        if (report.ownerMenu === 'ok' && server.getPlayers()[0]?.god) break;
        if (report.ownerMenu.startsWith('error') || performance.now() >= expires)
          throw Error('Owner dialog probe failed: ' + report.ownerMenu);
        await sleep(50, undefined, {signal});
      } while (true);
    }
    await measure('baseline', options.baselineSeconds, 0);
    if(options.attachmentSeconds) {
      for (const name of ['carriers','bodies','hidden','released']) {
        phase='setting up '+name;
        const text=name+' '+Math.min(cap,cohort.length)+'\n';
        writeFileSync(join(dir,'attachment-request.txt'),text);
        const reply=join(dir,'attachment-reply.txt');
        const deadline=performance.now()+8000;
        while(!existsSync(reply) || readFileSync(reply,'utf8')!==text) {
          poll();
          if(performance.now()>deadline)throw Error('Attachment probe timeout at '+name);
          await sleep(50,undefined,{signal});
        }
        await measure(name,options.attachmentSeconds,0);
      }
    }
    if (options.ownerMenu) {
      const observed = [report.firstPm, report.lastPm];
      const expected = options.busyPm
        ? report['sync-status'] === 'limited-pistol-pm-busy' && observed.every(pm => pm?.ready === false)
        : report['sync-status'] === 'ready' && observed.every(pm => pm?.ready &&
            pm.loaded === report.startingPm.loaded && pm.condition === report.startingPm.condition);
      if (!report.readyBeforeProbe || report['sync-error'] || !expected)
        throw Error('Returning owner synchronization did not match the requested equipment scenario');
    }
    if (options.powers) {
      phase = 'owner controls';
      const owner = () => server.getPlayers().find(p => p.id === viewerId);
      const waitFor = async (label, ready) => {
        const expires = performance.now() + 12000;
        while (!ready()) {
          poll();
          if (performance.now() > expires) throw Error('Timed out verifying ' + label + ': ' + owner()?.result);
          await sleep(50, undefined, {signal});
        }
      };
      await waitFor('playtest support', () => owner()?.supported && Number.isInteger(observedKits));
      const nativeResult = () => {
        const file = join(dir, 'powers-observed.txt');
        if (!existsSync(file)) return;
        const line = readFileSync(file, 'utf8');
        if (!line.endsWith('\n')) return;
        const [guns, ammo, elapsed, beforeHit, hp, torch, flashlight, drainElapsed, drainedHp] = line.trim().split(' ').map(Number);
        return {guns, ammo, elapsed, beforeHit, hp, torch, flashlight, drainElapsed, drainedHp};
      };
      await waitFor('native owner probe', nativeResult);
      const hintFile=join(dir,'aid-hint.txt');
      await waitFor('corpse search prompt',()=>existsSync(hintFile) && /^Search body \([^)]+\)/i.test(readFileSync(hintFile,'utf8')));
      report.searchPrompt=readFileSync(hintFile,'utf8').trim();
      if(report.searchPrompt.includes('ACTION_USE')) throw Error('Unresolved interaction binding');
      const initial = nativeResult();
      const groundY = viewer.y;
      report.powers = { before: observedKits, steps: [] };
      for (const [action, value, count] of [['god','on'],['noclip','on'],['noclip','off'],['give','medkit',2],['give','wpn_ak74',1],['give','ammo_5.45x39_fmj',1],
        ['give','device_flashlight',1],['give','device_torch_dummy',1],['god','off']]) {
        if (!server.onPlaytest({id:viewerId,action,value,count})) throw Error('Rejected ' + action);
        await waitFor(action, () => owner().result !== 'Waiting for game');
        const result = owner();
        report.powers.steps.push({action,value, result:result.result, god: result.god, noclip: result.noclip});
        if (action === 'god' && value === 'on') {
          await waitFor('god mode hit test', () => nativeResult()?.elapsed >= 500);
          const {beforeHit, hp} = nativeResult();
          report.powers.hit = {beforeHit,hp};
          if (hp < beforeHit-0.001) throw Error('God mode allowed direct hit damage');
          await waitFor('god mode ongoing condition test', () => nativeResult()?.drainElapsed >= 300);
          const restored = nativeResult();
          report.powers.condition = {drained: restored.drainedHp, restored: restored.hp};
          if (!(restored.drainedHp < beforeHit-0.05 && restored.hp >= beforeHit-0.001))
            throw Error('God mode failed to protect against ongoing health loss');
        }
        if (action === 'give' && value !== 'medkit') {
          const field = {wpn_ak74:'guns', 'ammo_5.45x39_fmj':'ammo', device_torch_dummy:'torch', device_flashlight:'flashlight'}[value];
          await waitFor('inventory grant of ' + value, () => nativeResult()?.[field] > initial[field]);
          report.powers[field] = nativeResult()[field] - initial[field];
          if (field !== 'ammo' && report.powers[field] !== count) throw Error('Unexpected grant count for '+value);
        } else if (action === 'give') {
          await waitFor('medkit inventory increase', () => observedKits >= report.powers.before + count);
          report.powers.after = observedKits;
        } else if (result.result !== 'Applied' || result[action] !== (value === 'on')) throw Error('Failed ' + action);
        if (action === 'noclip' && value === 'on') {
          await waitFor('server-observed flight', () => {
            const error = join(dir, 'flight-error.txt');
            if (existsSync(error)) throw Error(readFileSync(error, 'utf8'));
            return viewer.y > groundY + 0.6;
          });
          report.powers.lift = viewer.y - groundY;
        } else await sleep(250, undefined, {signal});
      }
    }
    phase = 'joining';
    for (let i = 0; i < cohort.length; i++) bots.push(openPeer(server.port, cohort[i], accounts[cohort[i]], i, viewer, fail, options.powers && i === 0));
    const target = Math.min(cap, cohort.length);
    await settle('full crowd and attachment placement', target, () => bots.every((bot) => bot.placed));
    if(options.stationarySeconds)await measure('stationary',options.stationarySeconds,target);
    const initialMoves = bots.map((bot) => bot.moved);
    movingSince = performance.now();
    await measure('crowd', options.seconds, target);
    if (options.powers) {
      const breath = join(dir,'healthy-breath.txt');
      report.powers.healthyBreath = existsSync(breath) ? readFileSync(breath,'utf8').trim() : 'missing';
      if (report.powers.healthyBreath !== 'quiet') throw Error('Healthy actor breathing check: '+report.powers.healthyBreath);
      const path = join(dir,'rifle-observed.txt');
      report.powers.rifle = existsSync(path) ? readFileSync(path,'utf8').trim() : 'missing';
      if (report.powers.rifle !== '0 0 3 0 0') throw Error('Unexpected local upgrades or visible attachments: '+report.powers.rifle);
    }
    report.movingPeers = bots.filter((bot, i) => bot.moved > initialMoves[i]).length;
    if (report.movingPeers !== cohort.length) throw Error('Some synthetic peers never moved during the measured crowd');
    phase = 'departure';
    for (const bot of bots.splice(0)) bot.close();
    await settle('crowd departure and attachment cleanup', 0, () => recent.at(-1)?.roster === '');
    if(options.hierarchyOnly) {
      if(existsSync(join(dir,'rendered.txt'))) throw Error('Client did not suppress the detailed bone probe');
      report.hierarchyOnly=true;
    }
    report.departureVerified = true;
    if(options.afterSeconds)await measure('after',options.afterSeconds,0);
    if (options.p95Ms !== undefined && report.phases.crowd.timing.p95MsUpper > options.p95Ms)
      throw Error(`Crowd p95 frame time exceeded the ${options.p95Ms} ms budget`);
  } catch (error) {
    fail(error);
  } finally {
    expectExit = true;
    for (const bot of bots) bot.close();
    if (stopCpu) report.process = await stopCpu();
    if (game) {
      try {
        bridge?.issue('quit');
        const exit = await Promise.race([game.exited, sleep(4500, null, { ref: false })]);
        if (!exit || exit.code !== 0) fail(exit?.error ?? Error('Disposable game did not acknowledge a clean quit'));
      } catch (error) { fail(error); }
      try { await game.dispose(); disposed = true; } catch (error) { fail(error); }
    }
    try { panel?.close(); admin?.close(); } catch (error) { fail(error); }
    try { bridge?.stop(); } catch (error) { fail(error); }
    if (server) {
      report.server = server.stats();
      if (options.npcWalk && disposed) {
        try {
          const file = join(dir, 'cadence.txt');
          if (!lstatSync(file).isFile() || !inside(dir, realpathSync(file))) throw Error('Unexpected NPC trace path');
          report.cadence = readFileSync(file, 'utf8').trim().split('\n').map(line => line.split(' ').map(Number));
          report.npcWalk = measureWalk(report.cadence);
        } catch (error) { fail(error); }
      }
      try { await server.close(); } catch (error) { fail(error); }
    }
    if ((!game || disposed) && mailboxOwned) {
      try {
        if (realpathSync(dir) !== dir || !inside(root, dir)) throw Error('Unexpected crowd mailbox during cleanup');
        rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
      } catch (error) { fail(error); }
    }
    if (lockOwned && (!game || disposed)) {
      try { rmSync(lock); } catch (error) { fail(error); }
    }
    try {
      Object.assign(report, { ok: !failure, elapsedMs: Math.round(performance.now() - started),
        ...(failure && { error: failure.message }) });
      writeFileSync(reportFd, JSON.stringify(report, null, 2) + '\n');
    } finally { closeSync(reportFd); }
  }
  if (failure) throw failure;
  return report;
}

export function parseCrowdArgs(args) {
  const settings = { 'attachment-seconds':[undefined,2,120], 'stationary-seconds':[undefined,0.5,300], 'after-seconds': [undefined,0.5,300], peers: [24, 1, maxPeers], seconds: [15, 0.5, 900], 'baseline-seconds': [3, 0.5, 120],
    'startup-ms': [120000, 500, 300000], 'min-samples': [30, 1, 5000], 'p95-ms': [undefined, 1, 60000] };
  const { values } = parseArgs({ args, options: { 'hierarchy-only':{type:'boolean'}, 'background-server':{type:'string'}, game: { type: 'string' }, output: { type: 'string' },
    disposable: { type: 'boolean' }, powers: { type: 'boolean' }, 'owner-menu': { type: 'boolean' }, 'busy-pm': { type: 'boolean' }, 'npc-walk': { type: 'boolean' }, ...Object.fromEntries(Object.keys(settings).map((key) => [key, { type: 'string' }])) } });
  if (!values.game || !values.output || !values.disposable)
    throw Error('Supply --game, --disposable, and a new --output report');
  const options = { game: resolve(values.game), output: resolve(values.output) };
  for (const [key, [defaultValue, min, max]] of Object.entries(settings)) {
    const value = values[key] === undefined ? defaultValue : Number(values[key]);
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max ||
        (['peers', 'startup-ms', 'min-samples'].includes(key) && !Number.isInteger(value))))
      throw Error(`--${key} must be within ${min}–${max}`);
    options[key.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = value;
  }
  if(values['hierarchy-only'] || options.attachmentSeconds) {
    if(values.powers||values['npc-walk']||values['owner-menu'])throw Error('Use hierarchy-only with a standalone crowd');
    options.hierarchyOnly=true;
  }
  if(values['background-server'])options.backgroundServer=resolve(values['background-server']);
  if (values.powers) options.powers = true;
  if (values['owner-menu']) {
    if (values.powers) throw Error('Run the power and UI probes separately');
    options.ownerMenu = true;
  }
  if (values['busy-pm']) {
    if (!options.ownerMenu) throw Error('--busy-pm requires --owner-menu');
    options.busyPm = true;
  }
  if (values['npc-walk']) {
    if (options.seconds + options.baselineSeconds > 30) throw Error('Use a short NPC walk of at most 30 seconds');
    options.npcWalk = true;
  }
  return options;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('Usage: node harness/crowd.mjs --game DIR --disposable --output REPORT [--peers N] [--seconds N] ' +
      '[--npc-walk] [--powers | --owner-menu [--busy-pm]] [--baseline-seconds N] [--stationary-seconds N] [--after-seconds N] [--hierarchy-only] [--attachment-seconds N] [--background-server DIR] [--startup-ms N] [--min-samples N] [--p95-ms N]');
  } else {
    const control = new AbortController();
    const interrupt = () => control.abort(Error('Crowd run interrupted'));
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const options = parseCrowdArgs(args);
      const result = await runCrowd(options, { signal: control.signal });
      console.log(`Crowd p95 at most ${result.phases.crowd.timing.p95MsUpper} ms; report ${options.output}`);
    } catch (error) {
      console.error(`Crowd failed: ${error.message}`);
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
}
