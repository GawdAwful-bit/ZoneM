import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from '../client/session.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { readCrowdFrame } from './crowd.mjs';

const loopback = '127.0.0.1';
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const levelPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const crowdFrameLimit = 24_576;
const contactByteLimit = 64 * 1024 * 1024;
const plans = new WeakSet();
const round = (value) => Math.round(value * 100) / 100;

function bounded(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

// Use players verbatim in provision() and relayOptions in startNetworkProxy().
export function planMixedSoak(totalPlayers, humanIds = ['alpha', 'bravo'], { allow48Connections = false } = {}) {
  if (typeof allow48Connections !== 'boolean') throw new TypeError('allow48Connections must be a boolean.');
  if (allow48Connections) {
    if (totalPlayers !== 48) throw new RangeError('allow48Connections requires exactly 48 total players.');
  } else bounded(totalPlayers, 8, 32, 'Total players for the shared loopback relay');
  if (!Array.isArray(humanIds) || humanIds.length !== 2 || !humanIds.every((id) => typeof id === 'string' && idPattern.test(id)))
    throw Error('Two private playtest IDs are required');
  const botIds = Array.from({ length: totalPlayers - 2 }, (_, index) => `soak-${String(index + 1).padStart(2, '0')}`);
  const ids = [...humanIds, ...botIds];
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length || ids.includes('crowd-viewer'))
    throw Error('Mixed soak IDs collide or use a reserved observer ID');
  const relayOptions = Object.freeze({ maxConnections: totalPlayers, ...(allow48Connections && { allow48Connections }) });
  const plan = Object.freeze({ totalPlayers, humanIds: Object.freeze([...humanIds]),
    botIds: Object.freeze(botIds), players: ids.join(','), relayOptions });
  plans.add(plan);
  return plan;
}

function localProfile(dir, id, serverPort, relayPort, build) {
  const file = join(dir, `player-${id}.json`);
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 16384) throw Error(`Invalid disposable invite for ${id}`);
  let invite;
  try { invite = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw Error(`Invalid disposable invite for ${id}`); }
  if (invite?.id !== id || invite.host !== loopback || invite.port !== serverPort || invite.secure !== true ||
      typeof invite.token !== 'string' || !/^[a-f0-9]{64}$/.test(invite.token) ||
      typeof invite.caPem !== 'string' || !invite.caPem.startsWith('-----BEGIN CERTIFICATE-----'))
    throw Error(`Invalid disposable TLS invite for ${id}`);
  return { id, token: invite.token, caPem: invite.caPem, secure: true, host: loopback,
    port: relayPort, build, liveWorld: true, run: `mixed-${randomUUID()}` };
}

function markObserver(client) {
  const dir = resolve(client.dir);
  if (realpathSync(dir) !== dir || !lstatSync(join(dir, 'test.flag')).isFile())
    throw Error(`Expected a disposable playtest mailbox for ${client.id}`);
  const token = randomBytes(16).toString('hex');
  const file = join(dir, 'crowd-token.txt');
  const handle = openSync(file, 'wx', 0o600);
  try { try { writeFileSync(handle, token + '\n'); } finally { closeSync(handle); } }
  catch (error) { unlinkSync(file); throw error; }
  return { client, token, dir, file, input: Buffer.alloc(crowdFrameLimit + 1),
    timing: new Uint32Array(60001), samples: 0, peakVisible: 0,
    lastFrameAt: performance.now(), lastStateAt: performance.now(), state: client.state,
    welcomes: client.welcomes, retries: client.retries, motion: new Map() };
}

function updateObserver(observer, now, botIds) {
  const { client } = observer;
  if (client.exited) throw Error(`${client.id} exited during the soak`);
  if (client.state !== observer.state) {
    observer.state = client.state;
    observer.lastStateAt = now;
    for (const row of client.state?.players ?? []) {
      if (!botIds.has(row.id)) continue;
      const prior = observer.motion.get(row.id);
      if (!prior || prior.level !== row.level) observer.motion.set(row.id, { level: row.level, firstX: row.x });
      else if (Math.abs(prior.firstX - row.x) >= 0.05) prior.moved = true;
    }
  }
  let frame;
  try {
    const handle = openSync(join(observer.dir, 'crowd-render.txt'), 'r');
    try {
      const bytes = readSync(handle, observer.input);
      if (bytes > crowdFrameLimit) throw Error(`${client.id} exceeded the frame telemetry size limit`);
      frame = readCrowdFrame(observer.input.toString('utf8', 0, bytes), observer.token);
    } finally { closeSync(handle); }
  } catch (error) {
    if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
  }
  if (!frame || frame.seq === observer.frame?.seq) return;
  if (frame.errors || frame.seq < (observer.frame?.seq ?? 0)) throw Error(`${client.id} reported a renderer error or timing reset`);
  observer.missed = (observer.missed ?? 0) + frame.seq - (observer.frame?.seq ?? 0) - 1;
  observer.frame = frame;
  observer.lastFrameAt = now;
  const visible = frame.peers.filter((peer) => peer.visible && botIds.has(peer.id)).length;
  observer.peakVisible = Math.max(observer.peakVisible, visible);
  for (const ms of frame.durations) {
    if (ms <= 0) continue;
    observer.timing[Math.ceil(ms)]++;
    observer.samples++;
    observer.maxFrameMs = Math.max(observer.maxFrameMs ?? 0, ms);
  }
}

function observerReport(observer, botIds, now, otherHuman) {
  const { client, frame, state, samples } = observer;
  const count = (rows, predicate) => rows?.filter(predicate).length ?? 0;
  let cumulative = 0;
  const p95 = samples ? observer.timing.findIndex((n) => (cumulative += n) >= Math.ceil(samples * 0.95)) : null;
  return { id: client.id, welcomes: client.welcomes, retries: client.retries ?? null,
    level: client.actor?.level ?? null, tick: state?.tick ?? null,
    snapshotAgeMs: round(now - observer.lastStateAt), telemetryAgeMs: round(now - observer.lastFrameAt),
    networkBots: count(state?.players, (row) => botIds.has(row.id)),
    movingBots: [...observer.motion.values()].filter((movement) => movement.moved).length,
    npcRows: client.scene?.rows?.length ?? null,
    down: client.scene?.down ?? null, hp:client.native?.inventory?.hp ?? null,
    ...(frame?.luaKiB!==undefined && {luaKiB:frame.luaKiB}),
    ...(frame?.conditions && {conditions:frame.conditions}),
    expectedBots: count(frame?.peers, (row) => row.expected && botIds.has(row.id)),
    visibleBots: count(frame?.peers, (row) => row.visible && botIds.has(row.id)),
    ...(otherHuman && { visibleCohortPeers: count(frame?.peers, (row) =>
      row.expected && row.visible && (row.id === otherHuman || botIds.has(row.id))) }),
    peakVisibleBots: observer.peakVisible, missedBatches: observer.missed ?? 0,
    frameTimes: { samples, p95MsUpper: p95, maxMs: observer.maxFrameMs ?? null } };
}

function sees(observer, id, present) {
  const frame = observer.frame;
  if (!frame || !observer.state) return false;
  const peer = frame.peers.find((row) => row.id === id);
  const network = observer.state.players.some((row) => row.id === id);
  return present ? network && peer?.expected && peer.visible : !network && !peer?.expected && !peer?.root;
}

function openBot(bot, fail, timeoutMs, moveMs, sceneMs, restore = false) {
  const link = { start: performance.now(), nextMove: 0, nextScene: 0, seq: 0, sceneSeq: 0, direction: 1,
    motion: 0, suspended: false, expectedClose: false };
  function spawn(pose) {
    if (!levelPattern.test(pose?.level ?? '') || ![pose.x, pose.y, pose.z].every(Number.isFinite))
      throw Error('invalid authoritative spawn');
    link.base = pose;
    link.pose = undefined;
    link.pending = link.sceneAt = undefined;
    link.seq = link.motion = 0;
    link.direction = 1;
    link.scene = false;
    link.lastState = performance.now();
  }
  link.session = connect(bot.profile, cordonSpawn(0), (frame) => {
    switch (frame.type) {
      case 'error': throw Error(`server rejected the session (${frame.code})`);
      case 'welcome':
        if (frame.id !== bot.id || link.base) throw Error('unexpected welcome');
        if ((restore && (!bot.identity || !frame.restored)) || (bot.identity &&
            (frame.worldId !== bot.identity.worldId || frame.characterId !== bot.identity.characterId)))
          throw Error('persistent identity was not restored');
        if (frame.worldId && frame.characterId) bot.identity ??= { worldId: frame.worldId, characterId: frame.characterId };
        link.welcome = frame;
        bot.welcomes++;
        link.hp = frame.vitals?.hp ?? 1;
        if (frame.vitals?.down) throw Error('disposable bot was down at login');
        spawn(frame.spawn);
        break;
      case 'zone':
        if (!link.target || frame.accepted !== true || frame.spawn?.level !== link.target)
          throw Error('server refused the scripted zone transfer');
        link.target = undefined;
        bot.transfers++;
        spawn(frame.spawn);
        break;
      case 'correction': throw Error('server corrected the scripted movement');
      case 'state': {
        const own = frame.players.find((pose) => pose.id === bot.id);
        if (!link.base || own?.level !== link.base.level) throw Error('missing own pose or wrong level');
        if (link.pending && frame.ack === link.pending.seq) {
          if (Math.abs(own.x - link.pending.x) > 0.0001) throw Error('acknowledged the wrong position');
          bot.moves++;
          bot.maxMoveMs = Math.max(bot.maxMoveMs, performance.now() - link.pending.at);
          link.pending = undefined;
        }
        link.pose = own;
        link.lastState = performance.now();
        break;
      }
      case 'scene':
        if (link.sceneAt === undefined) {
          if (link.suspended) break;
          throw Error('unsolicited scene');
        }
        bot.scenes++;
        bot.maxSceneMs = Math.max(bot.maxSceneMs, performance.now() - link.sceneAt);
        bot.peakNpcRows = Math.max(bot.peakNpcRows, frame.rows.length);
        link.sceneAt = undefined;
        link.scene = true;
        break;
    }
  }, (error) => {
    if (link.expectedClose && (error.message === 'Server disconnected' || ['ECONNRESET', 'EPIPE'].includes(error.code))) {
      link.outageClosed = true;
      return;
    }
    fail(Error(`${bot.id}: ${error.message}`));
  });
  link.step = (now) => {
    if (link.expectedClose) return;
    if (link.suspended) {
      // Mirror the native bridge heartbeat even while a cold zone suppresses scenes.
      if (link.target && now >= link.nextPing) {
        if (!link.session.send({type:'ping'})) throw Error(`${bot.id} stalled during zone heartbeat`);
        link.nextPing=now+2000;
        bot.zonePings=(bot.zonePings??0)+1;
      }
      return;
    }
    if (now - (link.lastState ?? link.start) > timeoutMs) throw Error(`${bot.id} timed out waiting for a player snapshot`);
    if ((link.pending && now - link.pending.at > timeoutMs) ||
        (link.sceneAt !== undefined && now - link.sceneAt > timeoutMs)) throw Error(`${bot.id} timed out waiting for a move or scene`);
    if (!link.pose) return;
    const send = (message) => {
      if (!link.session.send(message)) throw Error(`${bot.id} hit the TLS write buffer limit`);
    };
    if (!link.pending && now >= link.nextMove) {
      const base = link.base;
      link.motion += link.direction;
      if (Math.abs(link.motion) >= 4) link.direction *= -1;
      const x = Number((base.x + bot.facing * link.motion * 0.055).toFixed(5));
      const move = { type: 'move', seq: ++link.seq, x, y: base.y, z: base.z, yaw: base.yaw, flags: 0 };
      link.pending = { seq: move.seq, x, at: now };
      link.nextMove = now + moveMs;
      send(move);
    }
    if (link.sceneAt === undefined && now >= link.nextScene) {
      link.nextScene = now + sceneMs;
      link.sceneAt = now;
      send({ type: 'scene', seq: ++link.sceneSeq, restored: true,
        inventory: { hp: link.hp, weapon: 'none', loaded: 0, reserve: 0 }, actions: [] });
    }
  };
  return link;
}

export async function runMixedSoak({ plan, relay, server, localInvites, humans, output, disposable,
  signal, build = PLAYTEST, durationMs = 60_000, timeoutMs = 12_000, sampleMs = 1000,
  churnEveryMs = Math.min(15_000, Math.floor(durationMs / 4)), dropAtMs = [Math.floor(durationMs / 2)],
  outageMs = 450, joinSpacingMs = 75, moveMs = 100, sceneMs = 165, zoneLevels = [], zoneAtMs = [], zoneTimeoutMs = 90_000,
  restartServer, restartAtMs = restartServer ? Math.floor(durationMs * 2 / 3) : undefined,
  restartTimeoutMs = 30_000, maxHumanRetries = 6, p95Ms, protectObservers=false, verifyRestartWelcome, contactOutput,
} = {}) {
  if (disposable !== true || !plans.has(plan) || relay?.host !== loopback ||
      typeof relay.disconnectFor !== 'function' || typeof server?.stats !== 'function' ||
      typeof server.getPlayers !== 'function' || typeof output !== 'string' || !output ||
      typeof localInvites !== 'string' || !localInvites)
    throw Error('Mixed soak needs an explicit disposable loopback relay, provisioned invites, server and NDJSON output');
  bounded(relay.port, 1, 65535, 'Relay port');
  bounded(server.port, 1, 65535, 'Server port');
  if (relay.port === server.port) throw Error('Mixed soak requires the same distinct relay as the humans');
  if (plan.relayOptions.allow48Connections && relay.maxConnections !== 48)
    throw Error('The 48-player plan requires the explicitly configured 48-connection relay');
  if (!Array.isArray(humans) || humans.length !== 2 || !plan.humanIds.every((id) => humans.some((client) =>
    client.id === id && client.welcomes > 0 && client.actor?.level && Array.isArray(client.state?.players) && typeof client.dir === 'string')) ||
    new Set(humans.map((client) => resolve(client.dir))).size !== 2)
    throw Error('Mixed soak requires the two online playtest controller records and distinct mailboxes');
  for (const [value, min, max, name] of [
    [durationMs, 600, 8 * 60 * 60_000, 'Duration'], [timeoutMs, 500, 60_000, 'Timeout'],
    [sampleMs, 100, 60_000, 'Sample interval'], [churnEveryMs, 0, 600_000, 'Churn interval'],
    [outageMs, 50, 5000, 'Outage duration'], [joinSpacingMs, 20, 1000, 'Join spacing'],
    [moveMs, 50, 1000, 'Move interval'], [sceneMs, 100, 1000, 'Scene interval'],
    [zoneTimeoutMs, 500, 180_000, 'Zone timeout'],
    [restartTimeoutMs, 500, 180_000, 'Restart recovery timeout'], [maxHumanRetries, 1, 10, 'Human retry budget'],
  ]) bounded(value, min, max, name);
  if (p95Ms !== undefined) bounded(p95Ms, 1, 60_000, 'Frame budget');
  if (churnEveryMs && churnEveryMs < 100) throw Error('Churn interval must be zero or at least 100 ms');
  if (!Array.isArray(dropAtMs) || dropAtMs.length > 32 || dropAtMs.some((at, i) =>
    !Number.isSafeInteger(at) || at < 100 || at >= durationMs || (i && at <= dropAtMs[i - 1] + outageMs)))
    throw Error('Scripted drops must be increasing offsets within the steady load duration and spaced beyond the outage duration');
  if (!Array.isArray(zoneLevels) || zoneLevels.length > 8 || zoneLevels.some((level) =>
    typeof level !== 'string' || !levelPattern.test(level))) throw Error('Invalid zone itinerary');
  if(!Array.isArray(zoneAtMs) || zoneAtMs.length>32 || zoneAtMs.some((at,i)=>
    !zoneLevels.length || !Number.isSafeInteger(at) || at<100 || at>=durationMs ||
    (i>0 && at<=zoneAtMs[i-1]) || dropAtMs.includes(at) || restartAtMs===at))
    throw Error('Schedule zone round trips at distinct increasing offsets within the load phase');
  if (restartAtMs !== undefined || restartServer !== undefined) {
    if (typeof restartServer !== 'function') throw Error('A dedicated restart requires a restartServer callback');
    bounded(restartAtMs, 100, durationMs - 1, 'Restart offset');
    if (dropAtMs.includes(restartAtMs)) throw Error('Schedule the restart and relay drop at distinct offsets');
    if (humans.some((client) => !Number.isSafeInteger(client.retries) || client.retries < 0 ||
        !client.welcome?.worldId || !client.welcome?.characterId || !Array.isArray(client.scene?.rows)))
      throw Error('Dedicated restart requires persistent human welcomes, live scenes and cumulative retry counts');
  }
  if (verifyRestartWelcome !== undefined && (typeof verifyRestartWelcome !== 'function' || !restartServer))
    throw Error('Checkpoint welcome validation requires a dedicated restart');

  const botIds = new Set(plan.botIds);
  const otherHuman = (id) => plan.relayOptions.allow48Connections && plan.humanIds.find(other => other !== id);
  const roster = () => new Set(server.getPlayers().map(({ id }) => id));
  const before = roster();
  if (before.size !== 2 || !plan.humanIds.every((id) => before.has(id)))
    throw Error('Expected only the two human players online before mixed soak');
  if (humans[0].actor.level !== humans[1].actor.level) throw Error('Start both observers in the same zone');
  const inviteDir = resolve(localInvites);
  if (realpathSync(inviteDir) !== inviteDir) throw Error('Expected the disposable local invite directory');
  const bots = plan.botIds.map((id, i) => ({ id, profile: localProfile(inviteDir, id, server.port, relay.port, build),
    facing: i % 2 ? -1 : 1, welcomes: 0, moves: 0, scenes: 0, transfers: 0, maxMoveMs: 0, maxSceneMs: 0, peakNpcRows: 0 }));

  let contactPath, contactTracker, contactHandle, contactSidecar;
  if (contactOutput !== undefined) {
    if (typeof contactOutput !== 'string' || !contactOutput)
      throw Error('Expected a new sibling path for the mixed contact sidecar');
    const parent = realpathSync(dirname(resolve(output)));
    const requested = resolve(contactOutput);
    const sameName = process.platform === 'win32'
      ? basename(requested).toLowerCase() === basename(output).toLowerCase()
      : basename(requested) === basename(output);
    if (sameName || realpathSync(dirname(requested)) !== parent)
      throw Error('Expected a distinct sibling path for the mixed contact sidecar');
    contactPath = join(parent, basename(requested));
    if (lstatSync(contactPath, { throwIfNoEntry: false })) throw Error('Mixed contact sidecar already exists');
    const { createMixedContactTracker } = await import('./mixed-crowd-health-capture.mjs');
    contactTracker = createMixedContactTracker({ observers: plan.humanIds, bots: plan.botIds });
    contactSidecar = { rows: 0, bytes: 0, capped: false };
  }
  const outputHandle = openSync(output, 'wx', 0o600);
  const observers = [], started = performance.now();
  let allDrops = 0, churns = 0, restarts = 0, serverEpoch = 0;
  let phase = 'baseline', nextSample = 0, failure, interruption;
  let summary, runError;
  const fail = (error) => { failure ??= error; };
  const cpuStart = process.cpuUsage();
  const write = (type, fields = {}) => writeFileSync(outputHandle, JSON.stringify({ v: 1, type, phase,
    elapsedMs: round(performance.now() - started), ...fields }) + '\n');
  let protectedJoins=0;
  async function protect() {
    if(!protectObservers)return;
    const requested=new Set();
    await until('both observers to confirm test god mode',()=>{
      const players=server.getPlayers();
      let confirmed=0;
      for(const {id,scene} of humans) {
        if(scene?.down) throw Error(id+' was down before test protection');
        const player=players.find(row=>row.id===id);
        if(player?.god) {confirmed++;continue;}
        if(player?.supported && !requested.has(id) && server.onPlaytest({id,action:'god',value:'on'}))
          requested.add(id);
      }
      return confirmed===humans.length;
    },15000);
    protectedJoins++;
  }
  const report = (now) => {
    const cpu = process.cpuUsage(cpuStart);
    const { rss, heapUsed } = process.memoryUsage();
    return { churns, drops: allDrops, restarts, serverEpoch, ...(protectObservers && {protectedJoins}), server: server.stats(),
      ...(server.controllerProcess && {controllerProcess:server.controllerProcess()}), process: { rssBytes: rss,
      heapUsedBytes: heapUsed, cpuUserUs: cpu.user, cpuSystemUs: cpu.system },
    humans: observers.map((observer) => observerReport(observer, botIds, now, otherHuman(observer.client.id))),
    bots: bots.map(({ id, welcomes, moves, scenes, maxMoveMs, maxSceneMs, peakNpcRows, transfers, link }) =>
      ({ id, welcomes, moves, scenes, maxMoveMs: round(maxMoveMs), maxSceneMs: round(maxSceneMs),
        peakNpcRows, transfers, level: link?.base?.level ?? null })) };
  };
  function step() {
    signal?.throwIfAborted();
    if (failure) throw failure;
    const now = performance.now();
    if (interruption && now >= interruption.deadline) throw Error(`Timed out recovering from planned ${interruption.kind}`);
    const awaitingHumans = interruption?.awaitingHumans === true;
    for (const observer of observers) {
      updateObserver(observer, now, botIds);
      const { client, welcomes, retries } = observer;
      if (client.welcomes - welcomes > Number(awaitingHumans) || client.welcomes < welcomes)
        throw Error(`${client.id} joined outside the expected reconnect budget`);
      if (retries !== undefined && (!Number.isSafeInteger(client.retries) || client.retries < retries ||
          client.retries - retries > (awaitingHumans ? maxHumanRetries : 0)))
        throw Error(`${client.id} exceeded the expected network retry budget`);
      if (now - observer.lastFrameAt > timeoutMs || (!awaitingHumans && now - observer.lastStateAt > timeoutMs))
        throw Error(`${client.id} lost renderer or network telemetry`);
      if (contactTracker && !contactSidecar.capped && phase !== 'cleanup')
        contactTracker.observe(client, observer.frame, round(now - started), serverEpoch);
    }
    for (const bot of bots) bot.link?.step(now);
    if (now >= nextSample) {
      if (contactTracker && phase !== 'cleanup') {
        const elapsedMs = round(now - started);
        write('sample', { ...report(now), elapsedMs });
        if (!contactSidecar.capped) {
          const rows = contactTracker.sample(elapsedMs);
          const data = rows.map(row => JSON.stringify(row) + '\n').join('');
          const size = Buffer.byteLength(data);
          if (contactSidecar.bytes + size > contactByteLimit) contactSidecar.capped = true;
          else if (rows.length) {
            writeFileSync(contactHandle, data);
            contactSidecar.rows += rows.length;
            contactSidecar.bytes += size;
          }
        }
      } else write('sample', report(now));
      nextSample = now + sampleMs;
    }
    return now;
  }
  async function until(label, ready, bound = timeoutMs) {
    const deadline = performance.now() + bound;
    for (;;) {
      const now = step();
      if (ready()) return;
      if (now >= deadline) throw Error(`Timed out waiting for ${label}`);
      await sleep(20, undefined, { signal });
    }
  }
  function stop(bot) {
    bot.link?.session.close();
    bot.link = undefined;
  }
  const seen = (id, present) => observers.every((observer) => sees(observer, id, present));
  const ready = (bot) => bot.link?.scene && bot.link.pose && !bot.link.expectedClose;
  const visible = () => bots.every((bot) => ready(bot) && seen(bot.id, true)) &&
    (!plan.relayOptions.allow48Connections || observers.every((observer) =>
      sees(observer, otherHuman(observer.client.id), true)));
  const moving = () => observers.every((observer) => bots.every((bot) => observer.motion.get(bot.id)?.moved));
  async function joinAll(restore = false) {
    for (const bot of bots) {
      bot.link = openBot(bot, fail, timeoutMs, moveMs, sceneMs, restore);
      const at = performance.now() + joinSpacingMs;
      await until('paced TLS join', () => performance.now() >= at, timeoutMs + joinSpacingMs);
    }
    await until('network and rendered cohort on both humans', visible);
  }
  async function churn(bot) {
    write('churn-start', { id: bot.id });
    const started = performance.now();
    stop(bot);
    await until(`${bot.id} leaves the server and both human views`, () => !roster().has(bot.id) && seen(bot.id, false));
    bot.link = openBot(bot, fail, timeoutMs, moveMs, sceneMs);
    await until(`${bot.id} returns to both human views`, () => ready(bot) && seen(bot.id, true));
    churns++;
    write('churn-end', { id: bot.id, recoveryMs: round(performance.now() - started) });
  }
  async function recover(kind) {
    const restarting = kind === 'restart';
    const started = performance.now();
    const bound = restarting ? restartTimeoutMs : (bots.length * (joinSpacingMs + 20) + 4 * timeoutMs + outageMs);
    const controller = new AbortController();
    const restartSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const previousServer = server;
    const previousHumans = humans.map(({ welcome, state }) => ({ welcome, state }));
    const previousBots = bots.map(({ welcomes, moves, scenes }) => ({ welcomes, moves, scenes }));
    const postWelcome = new Map();
    if (restarting && bots.some((bot) => !bot.identity)) throw Error('Dedicated restart requires persistent synthetic characters');
    write(`${kind}-start`, restarting ? { serverEpoch, timeoutMs: bound, server: server.stats() } : { durationMs: outageMs });
    for (const bot of bots) bot.link.expectedClose = true;
    interruption = { kind, deadline: started + bound, awaitingHumans: true };
    let recovered = false;
    try {
      if (restarting) {
        let outcome;
        void Promise.resolve().then(() => restartServer({ signal: restartSignal })).then(
          (replacement) => { outcome = { replacement }; }, (error) => { outcome = { error }; });
        await until('the dedicated restart callback', () => outcome, bound);
        if (Object.hasOwn(outcome, 'error')) throw outcome.error ?? Error('Dedicated restart callback rejected without an error');
        const { replacement } = outcome;
        if (!replacement || replacement === previousServer || replacement.port !== previousServer.port ||
            typeof replacement.stats !== 'function' || typeof replacement.getPlayers !== 'function' ||
            previousServer.getPlayers().length)
          throw Error('Restart must stop the original dedicated server and return a new server on its original port');
        server = replacement;
        serverEpoch++;
      } else if (!await relay.disconnectFor(outageMs)) throw Error('Mixed soak relay did not reopen');

      await until('all old bot connections to close', () => bots.every((bot) => bot.link.outageClosed));
      for (const bot of bots) stop(bot);
      await until('human TLS recovery and empty bot views', () => {
        const online = roster();
        const restored = observers.map((observer, i) => {
          const { client } = observer;
          if (!online.has(client.id) || client.welcomes !== observer.welcomes + 1) return false;
          const previous = previousHumans[i];
          if (previous.welcome?.characterId && (client.welcome?.characterId !== previous.welcome.characterId ||
              client.welcome.worldId !== previous.welcome.worldId)) throw Error(`${client.id} changed persistent identity`);
          if (!restarting) return client.state !== previous.state;
          if (!client.welcome?.restored) throw Error(`${client.id} did not restore its checkpoint`);
          if (!postWelcome.has(client.id)) {
            verifyRestartWelcome?.(client.welcome);
            postWelcome.set(client.id, { state: client.state, scene: client.scene, frame: observer.frame?.seq });
          }
          const first = postWelcome.get(client.id);
          return client.state !== first.state && client.scene !== first.scene && Array.isArray(client.scene?.rows) &&
            observer.frame?.seq > first.frame && sees(observer, humans[1 - i].id, true);
        });
        return restored.every(Boolean) &&
          bots.every((bot) => !online.has(bot.id) && seen(bot.id, false));
      });
      const retryDeltas = observers.map(({ client, retries }) => retries === undefined ? null : client.retries - retries);
      if (retryDeltas.includes(0)) throw Error('A human client did not report an interruption retry');
      for (const observer of observers) {
        observer.motion.clear();
        observer.welcomes = observer.client.welcomes;
        observer.retries = observer.client.retries;
      }
      interruption.awaitingHumans = false;
      await protect();
      await joinAll(restarting);
      if (restarting && verifyRestartWelcome) for (const bot of bots) verifyRestartWelcome(bot.link.welcome);
      await until('fresh synthetic motion and scenes after interruption', () => moving() && bots.every((bot, i) =>
        bot.welcomes === previousBots[i].welcomes + 1 && bot.moves > previousBots[i].moves && bot.scenes > previousBots[i].scenes));
      if (restarting) restarts++;
      else allDrops++;
      write(`${kind}-end`, { recoveryMs: round(performance.now() - started), retryDeltas,
        welcomes: humans.map((client) => client.welcomes), ...report(performance.now()) });
      recovered = true;
    } finally {
      interruption = undefined;
      if (!recovered) controller.abort();
    }
  }
  async function zones() {
    if (!zoneLevels.length) return;
    phase = 'zones';
    const bot = bots[0];
    const origin = bot.link.base.level;
    if (zoneLevels.at(-1) !== origin) throw Error('Zone itinerary must return the staged bot to its original zone');
    for (const target of zoneLevels) {
      const { link } = bot, from = link.base.level;
      if (target === from) throw Error('Each zone leg must change levels');
      const started = performance.now();
      link.suspended = true;
      await until(`${bot.id} drains before travel`, () => !link.pending && link.sceneAt === undefined);
      write('zone-start', { id: bot.id, from, target });
      link.target = target;
      link.nextPing = started + 2000;
      const pingsBefore = bot.zonePings ?? 0;
      if (!link.session.send({ type: 'travel', level: target })) throw Error(`${bot.id} stalled during zone request`);
      await until(`${bot.id} receives its new zone and player snapshot`, () => !link.target && link.pose?.level === target, zoneTimeoutMs);
      link.suspended = false;
      await until(`${bot.id} receives a scene and converges in both human views`, () =>
        ready(bot) && seen(bot.id, target === origin));
      write('zone-end', { id: bot.id, from, target, pings:(bot.zonePings??0)-pingsBefore, recoveryMs: round(performance.now() - started) });
    }
  }

  try {
    write('start', { totalPlayers: plan.totalPlayers, durationMs, churnEveryMs, dropAtMs, zoneLevels, zoneAtMs,
      restartAtMs: restartAtMs ?? null, restartTimeoutMs, maxHumanRetries, ...(contactTracker && { captureContacts: true }) });
    if (contactPath) contactHandle = openSync(contactPath, 'wx', 0o600);
    for (const client of humans) observers.push(markObserver(client));
    await until('frame timing from both human clients', () => observers.every((observer) => observer.samples > 0));
    await protect();
    phase = 'ramp';
    await joinAll();
    phase = 'steady';
    write('steady-start', report(performance.now()));
    const measured = performance.now();
    const events = dropAtMs.map((at) => ({ at, kind: 'drop' }));
    if (restartAtMs !== undefined) events.push({ at: restartAtMs, kind: 'restart' });
    for (const at of zoneAtMs) events.push({at,kind:'zones'});
    events.sort((a, b) => a.at - b.at);
    let nextChurn = churnEveryMs ? churnEveryMs : Infinity, eventIndex = 0;
    for (;;) {
      const elapsed = performance.now() - measured;
      const event = events[eventIndex];
      if (event && elapsed >= event.at) {
        if(event.kind==='zones') {
          await zones();
          phase='steady';
        } else await recover(event.kind);
        eventIndex++;
        nextChurn = churnEveryMs ? performance.now() - measured + churnEveryMs : Infinity;
        continue;
      }
      if (elapsed >= durationMs) break;
      if (elapsed >= nextChurn) {
        await churn(bots[churns % bots.length]);
        nextChurn = performance.now() - measured + churnEveryMs;
        continue;
      }
      const due = Math.min(nextChurn, event?.at ?? Infinity, durationMs);
      await until('scheduled soak event', () => performance.now() - measured >= due, Math.max(20, due - (performance.now() - measured)) + 3000);
    }
    await until('all synthetic movement replicated to both humans', () => visible() && moving() && bots.every((bot) => bot.moves > 0));
    if (churnEveryMs && churnEveryMs < durationMs && !churns)
      throw Error('No periodic churn completed during the steady phase');
    await zones();
    summary = report(performance.now());
    if (contactSidecar) summary.contactSidecar = contactSidecar;
    if (p95Ms !== undefined && summary.humans.some((human) => human.frameTimes.p95MsUpper > p95Ms))
      throw Error(`A human client exceeded the ${p95Ms} ms p95 frame budget`);
    phase = 'cleanup';
    for (const bot of bots) stop(bot);
    await until('synthetic players and attachments removed on both humans', () => {
      const online = roster();
      return bots.every((bot) => !online.has(bot.id) && seen(bot.id, false)) && plan.humanIds.every((id) => online.has(id));
    });
    write('summary', { ok: true, ...summary, after: report(performance.now()) });
    return summary;
  } catch (error) {
    runError = error;
    write('failure', { message: error.message, ...report(performance.now()), ...(contactSidecar && { contactSidecar }) });
    throw error;
  } finally {
    const cleanupErrors = [];
    try {
      for (const bot of bots) stop(bot);
      const deadline = performance.now() + timeoutMs;
      const remaining = () => [...roster()].filter((id) => botIds.has(id));
      while (remaining().length && performance.now() < deadline) await sleep(20);
      const lingering = remaining();
      if (lingering.length) cleanupErrors.push(Error(`Synthetic connections still online: ${lingering.join(', ')}`));
      for (const observer of observers) {
        try {
          if (readFileSync(observer.file, 'utf8') === observer.token + '\n') unlinkSync(observer.file);
        } catch (error) { if (error.code !== 'ENOENT') cleanupErrors.push(error); }
      }
      if (cleanupErrors.length) {
        write('cleanup-failure', { errors: cleanupErrors.map((error) => error.message) });
        throw new AggregateError(runError ? [runError, ...cleanupErrors] : cleanupErrors, 'Mixed soak cleanup failed');
      }
    } finally {
      try { if (contactHandle !== undefined) closeSync(contactHandle); }
      finally { closeSync(outputHandle); }
    }
  }
}
