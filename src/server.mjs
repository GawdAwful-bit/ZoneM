import { destination, enteringChanger } from './travel.mjs';
import { createScene } from './scene.mjs';
import net from 'node:net';
import tls from 'node:tls';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { indexWorld, validPosition, validYaw, move, PLAYTEST, cordonSpawn } from './world.mjs';
import { openStore } from './store.mjs';
import { verifyProfile, matchesPassword } from './identity.mjs';
import { snapshot, scenePacket } from './replication.mjs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const validToken = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
const encode = (msg) => JSON.stringify(msg) + '\n';


// Only the local owner CLI calls this function. A network acknowledgement
// can confirm a server-issued request but cannot select its target or effect.
export function ownerControls(players, items, isDown) {
  function queue({ action, id, value, count }) {
    const p = players.get(id);
    if (!items || !p?.controls || !p.sceneReady || p.transfer || p.pendingPower ||
        p.socket.destroyed || p.socket.writableEnded || p.socket.writableNeedDrain) return false;
    const give = action === 'give';
    if (give ? typeof value !== 'string' || !/^(?:[a-z0-9_]{1,64}|ammo_[0-9]{0,2}\.[0-9]{1,3}[a-z0-9_]{1,48})$/.test(value) || !Object.hasOwn(items, value) ||
        !Number.isInteger(count) || count < 1 || count > 10 :
        !['god','noclip'].includes(action) || !['on','off'].includes(value) || count !== undefined) return false;
    if (isDown(id) && (give || value === 'on')) return false;
    const command = {
      type: 'playtest', request: randomUUID(),
      god: action === 'god' ? value === 'on' : !!p.god,
      noclip: action === 'noclip' ? value === 'on' : !!p.noclip,
      ...(give && {section: value, count}),
    };
    p.pendingPower = command;
    p.powerDeadline = performance.now() + 10000;
    p.powerResult = 'Waiting for game';
    p.socket.write(encode(command));
    return true;
  }
  function confirm(p, msg) {
    const command = p.pendingPower;
    if (!command || msg.request !== command.request || typeof msg.ok !== 'boolean') return false;
    p.pendingPower = undefined;
    if (msg.ok) {
      p.god = command.god;
      p.noclip = command.noclip;
      p.powerResult = command.section ? 'Given ' + command.count + ' x ' + command.section : 'Applied';
    } else p.powerResult = 'Game could not apply the request';
    return true;
  }
  function roster() {
    return [...players.values()].map(p => {
      if (p.pendingPower && performance.now() > p.powerDeadline) {
        p.pendingPower = undefined;
        p.powerResult = 'Unconfirmed. Check in game before retrying';
      }
      return { id: p.pose.id, name: p.pose.name ?? p.pose.id, god: !!p.god, noclip: !!p.noclip,
        supported: !!(items && p.controls && p.sceneReady && !p.transfer), result: p.powerResult ?? '' };
    });
  }
  return {queue, confirm, roster};
}

export async function startServer({
  port = 25370,
  name = 'ZoneM server',
  host = '127.0.0.1',
  accounts,
  maxPlayers = 256,
  enabled = [],
  moduleRegistry,
  moduleSettings,
  dbPath = ':memory:',
  transport,
  playtest = false,
  profiles = false,
  password = '',
  metadata = {},
  persistCharacters = true,
  tickRate = 20,
  visibilityRadius = 150,
  maxVisible = 47,
  banned = new Set(),
  onAudit = () => {},
  onTickPhases,
  geometry,garbageGeometry,extraGeometry={},portals,packs,settleArrival = target => target,
  simulation,
  zones, rotation, adminItems, stashPlacement, training,
} = {}) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name))
    throw Error('Invalid server name');
  if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 10000)
    throw Error('Invalid player limit');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid port');
  if (
    !accounts ||
    Array.isArray(accounts) ||
    !Object.keys(accounts).length ||
    Object.entries(accounts).some(([id, token]) => !validId(id) || !validToken(token))
  )
    throw Error('Invalid accounts');
  if (!transport && !['127.0.0.1', '::1'].includes(host)) throw Error('Non-loopback hosting requires TLS');
  if (profiles && !transport) throw Error('Profile login requires TLS');
  const details = profiles
    ? {
        profiles: true,
        password: !!password,
        description: metadata.description ?? '',
        region: metadata.region ?? '',
        tags: metadata.tags ?? '',
        mods: metadata.mods ?? '',
      }
    : {};
  for (const [value, min, max] of [
    [tickRate, 10, 30],
    [visibilityRadius, 20, 500],
    [maxVisible, 1, 47],
  ])
    if (!Number.isInteger(value) || value < min || value > max)
      throw Error('Invalid server simulation setting');
  if (training!==undefined && (!playtest || !persistCharacters || typeof training?.snapshot!=='function'))
    throw Error('Native training requires a persistent playtest world and a trusted observer');
  let stashAccounts, stashDbPath;
  if (stashPlacement !== undefined && stashPlacement?.enabled !== false) {
    const policy = stashPlacement;
    if (policy?.enabled !== true || playtest !== true || persistCharacters !== true ||
        typeof dbPath !== 'string' || !dbPath || dbPath === ':memory:' || dbPath.startsWith('file:') ||
        !Array.isArray(policy.playerIds) || !policy.playerIds.length ||
        ![...policy.playerIds].every(validId) ||
        !['openAuthority', 'placement', 'reachable', 'canSpend', 'workerFor'].every((key) => typeof policy[key] === 'function'))
      throw Error('Stash placement requires a persistent playtest, an account allowlist and trusted authority policies');
    if (policy.withdrawals !== undefined && (!['127.0.0.1','::1'].includes(host) ||
        policy.withdrawals?.enabled !== true ||
        !['nativeFor','bindAuthorization'].every(key=>typeof policy.withdrawals[key]==='function')))
      throw Error('Stash withdrawals require a loopback playtest and an authorized worker');
    stashAccounts = new Set(policy.playerIds);
    stashDbPath = resolve(dbPath);
  }
  const interval = 1000 / tickRate;
  const store = openStore(stashDbPath ?? dbPath, enabled, playtest, moduleRegistry, moduleSettings);
  const world = store.world;
  const available=zones?.levels??(zones?['l01_escape','l02_garbage']:['l01_escape']);
  const geometryFor = (level)=>level==='l01_escape'?geometry:level==='l02_garbage'?garbageGeometry:extraGeometry[level];
  function persistVitals(id,hp,until) {
    const p=players.get(id);
    if(!p?.characterId) return;
    const recoverAt=until===null?null:p.vitals?.recoverAt ?? Date.now()+Math.max(0,Math.round(until-performance.now()));
    if(p.vitals?.hp===hp && p.vitals.recoverAt===recoverAt) return;
    world.saveVitals(p.characterId,hp,recoverAt);
    p.vitals={hp,recoverAt};
  }
  const treatment=persistCharacters && world ? {
    available:(id,section,count)=>players.get(id)?.firstAid?.available(section,count),
    assist(id,target,section,token){
      const patient=players.get(target);
      if(!patient?.characterId || !players.get(id)?.firstAid?.assist(patient.characterId,section,token))return false;
      patient.vitals={hp:1,recoverAt:null};
      return true;
    },
  } : undefined;
  const scene = playtest ? createScene(geometryFor, zones?.simulation ?? simulation,persistVitals,persistCharacters?world?.ground:undefined,treatment,
    { visibilityRadius, maxVisible }) : undefined;
  const players = new Map(),
    connections = new Set();
  let closing, stashDb, stashScene, validDeliveryRun;
  const stashSessions = new WeakMap();

  function stashSession(handle) {
    const player = stashSessions.get(handle);
    if (!player || closing || player.stashHandle !== handle || player.transfer || player.awaitVitals ||
        player.socket.destroyed || player.socket.writableEnded || !player.characterId) return;
    const { id } = player.pose;
    if (players.get(id) !== player || banned.has(id) || scene.down(id)) return;
    return { active: true, id, characterId: player.characterId, pose: { ...player.pose } };
  }
  const controls = ownerControls(players, playtest && adminItems, id => scene.down(id));
  const resumes = new Map();
  function audit(type, id) {
    try {
      onAudit({ type, id });
    } catch {
      console.error('Audit handler failed');
    }
  }
  if (stashAccounts) {
    try {
      // The optional adapter is outside the default dedicated package.
      const { createStashScene } = await import('./stash-scene.mjs');
      stashDb = new DatabaseSync(stashDbPath);
      const { openAuthority, placement, reachable, canSpend, workerFor } = stashPlacement;
      const policy = { enabled: true, worldId: world.worldId, liveSession: stashSession };
      const stashes = openAuthority(stashDb, { ...policy, placement, reachable, canSpend, workerFor });
      const onError = () => audit('stash-error');
      const take = stashPlacement.withdrawals;
      if (take) {
        const { openStashClaims } = await import('./stash-claim.mjs');
        const { isDeliverableStashLot, validStashDeliveryRun } = await import('./persistence.mjs');
        validDeliveryRun = validStashDeliveryRun;
        const { fenceStashViews, withStashClaimScene } = await import('./stash-claim-scene.mjs');
        const liveSession = handle => stashSessions.get(handle)?.stashReceipts ? stashSession(handle) : undefined;
        const claims = openStashClaims(stashDb, { ...policy, liveSession, readApproved:stashes.read,
          reachable, nativeFor:take.nativeFor, deliverable:isDeliverableStashLot, recipientDelivery:true });
        take.bindAuthorization(claims.authorization);
        const views = createStashScene({ ...policy, stashes:fenceStashViews(stashes,claims), onError });
        stashScene = withStashClaimScene(views,{ ...policy,liveSession,claims,onError });
      } else {
        stashScene = createStashScene({ ...policy, stashes, onError });
      }
    } catch (error) {
      try { stashDb?.close(); } finally { store.close(); }
      throw error;
    }
  }

  async function closeStores() {
    try {
      await stashScene?.close();
    } finally {
      try { stashDb?.close(); } finally { store.close(); }
    }
  }
  const manifest = {
    geometry: !!geometry,
    version: 1,
    game: '1.5.3',
    engine: 'MT-2026.12.26',
    api: store.manifest.apiVersion,
    modules: enabled.map((name) => ({ name, schema: store.manifest.modules[name].schemaVersion })),
  };
  const content = playtest
    ? { build: PLAYTEST, map: 'Cordon', manifest, ...(zones && { levels:available }) }
    : {};
  const metrics = {
    moduleErrors: 0,
    tick: 0,
    peakPlayers: 0,
    moves: 0,
    rejected: 0,
    snapshots: 0,
    skipped: 0,
    bytes: 0,
    maxTickMs: 0,
    overruns: 0,
  };

  function notify(type, player) {
    store.notify(
      type,
      {
        worldId: world?.worldId,
        playerId: player?.pose.id,
        characterId: player?.characterId,
      },
      (name) => {
        metrics.moduleErrors++;
        audit('module-error', name);
      },
    );
  }

  function depart(player) {
    player.releaseZone?.();
    players.delete(player.pose.id);
    scene?.leave(player.pose.id);
    audit('leave', player.pose.id);
    notify('player.leave', player);
  }

  function accept(socket) {
    socket.setNoDelay(true);
    socket.setEncoding('utf8');
    let player,
      buffer = '',
      ended = false;
    let deadline = performance.now() + 5000;
    let tokens = 80,
      last = performance.now();
    const send = (msg) => socket.write(encode(msg));
    function reject(code, close = false) {
      metrics.rejected++;
      if (close) {
        ended = true;
        socket.end(encode({ type: 'error', code }));
        socket.setTimeout(1000, () => socket.destroy());
      } else send({ type: 'error', code });
    }
    function handle(m) {
      const now = performance.now();
      tokens = Math.min(80, tokens + (now - last) * 0.04);
      last = now;
      tokens -= m?.type === 'scene' ? 2 : m?.type === 'command' ? 5 : 1;
      if (tokens < 0 || socket.writableLength > 524288) return reject('OVERLOADED', true);
      if (!m || typeof m !== 'object' || Array.isArray(m)) return reject('BAD_FRAME', true);
      if (!player) {
        if (m.type === 'status' && m.v === 1) {
          ended = true;
          socket.end(
            encode({
              type: 'status',
              v: 1,
              name,
              online: players.size,
              maxPlayers,
              enabled,
              ...content,
              ...details,
            }),
          );
          socket.setTimeout(1000, () => socket.destroy());
          return;
        }
        if (!['join', 'check'].includes(m.type) || m.v !== 1) return reject('PROTOCOL', true);
        if (playtest && m.build !== PLAYTEST) return reject('INCOMPATIBLE', true);
        const usingProfile = m.publicKey !== undefined;
        if (usingProfile) {
          if (!profiles || !validId(m.id) || Object.hasOwn(accounts, m.id) || !verifyProfile(socket, m))
            return reject('AUTH', true);
          if (!matchesPassword(password, m.password)) return reject('PASSWORD', true);
        } else if (
          !validId(m.id) ||
          !Object.hasOwn(accounts, m.id) ||
          !validToken(m.token) ||
          !timingSafeEqual(Buffer.from(m.token), Buffer.from(accounts[m.id]))
        )
          return reject('AUTH', true);
        if (banned.has(m.id)) {
          audit('ban', m.id);
          return reject('BANNED', true);
        }
        if (players.has(m.id)) return reject('ALREADY_ONLINE', true);
        if (players.size >= maxPlayers) return reject('FULL', true);
        if (m.type === 'check') {
          ended = true;
          socket.end(encode({ type: 'ready', v: 1, ...content, ...(packs && {packs}) }));
          socket.setTimeout(1000, () => socket.destroy());
          return;
        }
        if (typeof m.level !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(m.level) || !validPosition(m))
          return reject('INVALID_SPAWN', true);
        if (!validYaw(m)) return reject('INVALID_YAW', true);
        const { id, level, x, y, z } = m;
        if (playtest && !available.includes(level))
          return reject('CORDON_ONLY', true);
        let spawn, slot, character, downUntil, admission;
        if (playtest) {
          const recent = resumes.get(id);
          resumes.delete(id);
          const occupied = new Set([...players.values()].map((p) => p.slot));
          slot = 0;
          while (occupied.has(slot)) slot++;
          const resumed = recent && recent.until > now && m.run === recent.run && typeof m.run === 'string';
          if (resumed) downUntil = recent.downUntil;
          if (persistCharacters) {
            try {
              character = world.character(id);
            } catch (error) {
              audit('save-error', id);
              throw error;
            }
          }
          if(rotation){
            try {
              admission=rotation.plan({slot,resume:resumed?recent.pose:undefined,saved:character?.spawn});
            } catch(error) {
              if(error.code==='ZONE_UNAVAILABLE')return reject('ZONE_UNAVAILABLE',true);
              throw error;
            }
          }
          spawn = admission?.spawn ?? (resumed ? recent.pose : (character?.spawn ?? cordonSpawn(slot)));
          if (!available.includes(spawn.level)) return reject('ZONE_UNAVAILABLE', true);
        }
        player = {
          pose: spawn
            ? { ...spawn, id }
            : { id, level, x, y, z, ...(Object.hasOwn(m, 'yaw') ? { yaw: m.yaw } : {}) },
          slot,
          characterId: character?.id,
          run: typeof m.run === 'string' && m.run.length <= 64 ? m.run : undefined,
          socket,
          ack: 0,
          movedAt: now,
          credit: 2,
          delta: m.delta === true,
          npcDelta: playtest && m.npcDelta === 1,
          controls: m.controls === 1 && m.liveWorld === true,
        };
        if (usingProfile) player.pose.name = m.name;
        if (world) {
          try {
            world.checkpoint([player]);
          } catch (error) {
            audit('save-error', id);
            throw error;
          }
        }
        if(player.characterId) {
          player.training=training?.snapshot(world.worldId,player.characterId);
          player.vitals=world.vitals(player.characterId);
          if(player.vitals?.recoverAt!=null)
            downUntil=now+Math.max(0,player.vitals.recoverAt-Date.now());
          if(m.liveWorld===true) {
            if(m.pm===true)player.ammunition=world.ammunition(player.characterId);
            if(m.pm===true)player.firstAid=world.firstAid(player.characterId);
            player.stashReceipts = !!(m.pm===true && stashAccounts?.has(id) && validDeliveryRun?.(player.run));
            player.gear=world.liveInventory(player.characterId,player.run,player.ammunition,player.firstAid,
              {stashReceipts:player.stashReceipts});
            player.awaitVitals=!!player.vitals;
          }
        }
        player.releaseZone=zones?.retain?.(player.pose.level);
        players.set(id, player);
        if(admission)rotation.commit(admission);
        if (downUntil !== undefined) scene.resumeDown(id, downUntil);
        audit('join', id);
        notify('player.join', player);
        metrics.peakPlayers = Math.max(metrics.peakPlayers, players.size);
        send({
          type: 'welcome',
          ...(packs && {packs}),
          v: 1,
          id,
          hz: tickRate,
          enabled,
          delta: player.delta,
          ...content,
          spawn,
          characterId: player.characterId,
          worldId: world?.worldId,
          ...(player.training && {training:player.training}),
          ...(player.ammunition && {pm:player.ammunition.initial,kits:player.firstAid.initial}),
          ...(player.awaitVitals && {vitals:{hp:player.vitals.hp,down:downUntil!==undefined}}),
          restored: !!character?.spawn,
        });
        if (zones && spawn?.level && spawn.level!=='l01_escape') {
          player.transfer=true;
          zones.ensure(spawn.level).then(()=>{
            if (!ended && !socket.destroyed) player.transfer=false;
          }).catch(() => {
            if (!ended && !socket.destroyed) reject('ZONE_UNAVAILABLE', true);
          });
        }
        if (world) {
          send(world.clock());
        }
      } else if (m.type === 'playtestAck') {
        if (!controls.confirm(player, m)) return reject('INVALID_PLAYTEST_ACK');
      } else if (player.transfer) {
        if (m.type === 'ping') send({ type: 'pong', tick: metrics.tick });
      } else if (playtest && m.type === 'travel') {
        player.sceneBase = undefined;
        const target = zones && !scene.down(player.pose.id) && (portals??{destination}).destination(player.pose, m.level);
        if (!target) {
          send({ type: 'zone', accepted: false, spawn: player.pose });
          player.previous = undefined;
        } else {
          const releaseTarget=zones.retain?.(target.level);
          player.transfer = true;
          player.stashHandle = undefined;
          scene.transfer(player.pose.id);
          player.god = player.noclip = player.sceneReady = false;
          player.pendingPower = player.powerResult = undefined;
          const active = () =>
            !closing && !ended && !socket.destroyed && players.get(player.pose.id) === player;
          zones
            .ensure(target.level)
            .then(() => {
              if (!active()) {releaseTarget?.();return;}
              // Only a server-selected portal may settle on its supporting floor.
              const pose = { ...player.pose, ...(portals ? settleArrival(target) : target) };
              const next = { ...player, pose };
              // Keep the original checkpoint if loading or persistence fails.
              world?.checkpoint([next]);
              player.releaseZone?.();
              Object.assign(player, {
                releaseZone:releaseTarget,
                pose,
                saved: next.saved,
                transfer: false,
                previous: undefined,
                movedAt: performance.now(),
                credit: 2,
                ack: 0,
              });
              send({ type: 'zone', accepted: true, spawn: pose });
            })
            .catch(() => {
              releaseTarget?.();
              if (!active()) return;
              player.transfer = false;
              player.previous = undefined;
              send({ type: 'zone', accepted: false, spawn: player.pose });
            });
        }
      } else if (m.type === 'move') {
        if (scene?.down(player.pose.id) && validPosition(m)) {
          const p = player.pose;
          if (Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z) > 0.45)
            return send({ type: 'correction', pose: p, rejectedSeq: Number.isSafeInteger(m.seq) ? m.seq : undefined });
          Object.assign(m, { x: p.x, y: p.y, z: p.z, flags: (p.flags ?? 0) | 1 });
        }
        const code = move(player, m, now, player.noclip ? undefined : geometryFor(player.pose.level), player.noclip === true);
        if (playtest && (code === 'TOO_FAST' || code === 'OBSTRUCTED')) {
          if (zones && (portals??{enteringChanger}).enteringChanger(player.pose, m)) return;
          metrics.rejected++;
          send({ type: 'correction', pose: player.pose, rejectedSeq: m.seq });
          return;
        }
        if (code) return reject(code);
        metrics.moves++;
      } else if (scene && m.type === 'scene') {
        if (player.awaitVitals && m.restored!==true) return;
        player.awaitVitals=false;
        const recipient = player.characterId && world?.loot;
        if (recipient && m.received !== undefined) {
          try {
            recipient.acknowledge(player.characterId, m.received);
            player.gear?.acknowledge(m.received);
          } catch (error) {
            if (error instanceof RangeError) return reject('INVALID_RECEIPT',true);
            throw error;
          }
        }
        // Protection suppresses strikes below. Preserve the actor's measured
        // health for teammates and the character checkpoint.
        const frame = scene.update(player.pose, m, now, recipient ?
          grant => {
            const result=world.confirmLoot(player.characterId,grant);
            if(Object.hasOwn(player.firstAid?.initial??{},grant.section))player.firstAid.credited();
            if(grant.section==='ammo_9x18_fmj')player.ammunition?.credited(performance.now());
            return result;
          } : undefined,player.ammunition);
        if (frame) {
          if(!frame.aid)player.firstAid?.observe(m.inventory.kits);
          if(player.gear){
            player.gear.observe(m.inventory.stock);
            frame.rewards=player.gear.next();
            const track=player.gear.track();
            if(track.length)frame.track=track;
            const use=player.gear.use?.(m.inventory.use,m.inventory.stock,!frame.down && m.inventory.hp>0);
            if(use)frame.use=use;
          }else if(recipient)frame.rewards=recipient.pending(player.characterId);
          player.sceneReady = true;
          if (player.god && frame.strikes) {
            // Retire covered strikes while keeping the NPC target active.
            const last = frame.strikes.at(-1);
            if (last) (zones?.simulation ?? simulation)?.defend?.(player.pose, now, false, last.seq);
            delete frame.strikes;
          }
          if(training && player.characterId) {
            player.training??=training.snapshot(world.worldId,player.characterId);
            if(player.training) {
              frame.training=player.training;
              if(player.pose.level==='l01_escape') {
                const objective=training.objective?.(world.worldId,player.characterId);
                if(objective)frame.objective=objective;
              }
            }
          }
          send(scenePacket(player,frame));
          if (stashScene) {
            if (frame.down) player.stashHandle = undefined;
            else if (Object.hasOwn(m, 'stash') && stashAccounts.has(player.pose.id)) {
              if (!player.stashHandle) {
                player.stashHandle = {};
                stashSessions.set(player.stashHandle, player);
              }
              const handle = player.stashHandle;
              stashScene.dispatch(handle,m,frame)?.then((result) => {
                if (result && !ended && stashSession(handle) && !socket.writableNeedDrain)
                  send(result);
              }).catch(() => audit('stash-error', player.pose.id));
            }
          }
        }
      } else if (m.type === 'command') {
        const result = store.execute(player.pose.id, m);
        send({ type: 'result', request: typeof m.request === 'string' ? m.request : null, ...result });
      } else if (m.type === 'ping') send({ type: 'pong', tick: metrics.tick });
      else return reject('BAD_TYPE');
      deadline = now + 15000;
    }

    const watchdog = setInterval(() => {
      if (performance.now() > deadline) socket.destroy();
      else if (player && !ended && banned.has(player.pose.id)) {
        audit('ban', player.pose.id);
        reject('BANNED', true);
      }
    }, 1000);
    socket.on('close', () => {
      clearInterval(watchdog);
      if (player && players.get(player.pose.id) === player) {
        if (!closing && world) {
          try {
            world.checkpoint([player]);
          } catch (e) {
            audit('save-error', player.pose.id);
            console.error('Character save failed', e.code);
          }
        }
        if (playtest && player.run) {
          if (resumes.size >= maxPlayers * 2) resumes.delete(resumes.keys().next().value);
          resumes.set(player.pose.id, {
            run: player.run,
            pose: player.pose,
            downUntil: scene.downUntil(player.pose.id),
            until: performance.now() + 120000,
          });
        }
        depart(player);
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      if (ended) return;
      buffer += chunk;
      let end;
      while (!ended && (end = buffer.indexOf('\n')) !== -1) {
        if (end > 4096) return reject('FRAME_SIZE', true);
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          return reject('BAD_JSON', true);
        }
        try {
          handle(m);
        } catch (error) {
          console.error('Session error', error.code ?? error.name);
          return reject('INTERNAL', true);
        }
      }
      if (!ended && buffer.length > 4096) reject('FRAME_SIZE', true);
    });
  }

  const server = transport
    ? tls.createServer({ ...transport, handshakeTimeout: 5000 }, accept)
    : net.createServer(accept);
  server.maxConnections = maxPlayers + 64;
  server.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  try {
    server.listen({ host, port, backlog: 1024 });
    await once(server, 'listening');
  } catch (error) {
    await closeStores();
    throw error;
  }
  notify('server.start');
  // Schedule against a monotonic deadline so coarse platform timers don't
  // accumulate drift. Drop missed slots instead of sending catch-up bursts.
  let target = performance.now() + interval;
  let nextSave = performance.now() + 2000;
  let currentClock;
  let timer = setTimeout(function tick() {
    const start = performance.now();
    metrics.tick++;
    const phases = onTickPhases && {
      tick: metrics.tick, lateMs: Math.max(0, start - target),
      checkpointMs: null, worldClockMs: null, workerClockMs: null, replicationMs: 0,
    };
    if (world && start >= nextSave) {
      nextSave = start + 2000;
      let phaseStart = phases ? performance.now() : 0;
      try {
        world.checkpoint(players.values());
      } catch (e) {
        audit('save-error');
        console.error('World checkpoint failed', e.code);
      }
      if (phases) {
        const end = performance.now();
        phases.checkpointMs = end - phaseStart;
        phaseStart = end;
      }
      const targetClock=world.clock();
      const clockWorker = zones?.simulation ?? simulation;
      if (phases) {
        const end = performance.now();
        phases.worldClockMs = end - phaseStart;
        phaseStart = end;
      }
      clockWorker?.syncClock?.(targetClock);
      if (phases) {
        const end = performance.now();
        if (clockWorker?.syncClock) phases.workerClockMs = end - phaseStart;
        phaseStart = end;
      }
      const clock = encode(targetClock);
      if (clock !== currentClock) {
        currentClock = clock;
        for (const { socket } of players.values())
          if (!socket.destroyed && !socket.writableEnded && !socket.writableNeedDrain) socket.write(clock);
      }
      if (phases) phases.replicationMs = performance.now() - phaseStart;
    }
    const replicationStart = phases ? performance.now() : 0;
    const visible = indexWorld(
      zones ? [...players.values()].filter((p) => !p.transfer) : players.values(),
      visibilityRadius,
      maxVisible,
    );
    for (const session of players.values()) {
      if (session.transfer) continue;
      const { socket, pose } = session;
      if (socket.destroyed || socket.writableEnded || socket.writableNeedDrain) {
        metrics.skipped++;
        continue;
      }
      const frame = encode(snapshot(session, metrics.tick, visible(pose)));
      metrics.bytes += frame.length;
      metrics.snapshots++;
      socket.write(frame);
    }
    const finished = performance.now();
    const cost = finished - start;
    metrics.maxTickMs = Math.max(metrics.maxTickMs, cost);
    if (cost > interval) metrics.overruns++;
    target += interval;
    const now = performance.now();
    if (target <= now) target = now + interval;
    timer = setTimeout(tick, Math.max(1, Math.ceil(target - now)));
    if (phases) {
      phases.elapsedMs = cost;
      phases.replicationMs += finished - replicationStart;
      onTickPhases(phases);
    }
  }, interval);
  return {
    port: server.address().port,
    onPlaytest: controls.queue,
    getPlayers: controls.roster,
    stats: () => ({ ...metrics, online: players.size }),
    close() {
      return (closing ??= new Promise((resolve, reject) => {
        clearTimeout(timer);
        let saveError;
        try {
          world?.checkpoint(players.values());
        } catch (e) {
          audit('save-error');
          saveError = e;
        }
        // Some platforms emit socket close events after the listener closes.
        for (const player of players.values()) depart(player);
        notify('server.stop');
        server.close(() => {
          closeStores().then(() => {
            if (saveError) reject(saveError);
            else resolve();
          }, reject);
        });
        for (const socket of connections) socket.destroy();
      }));
    },
  };
}

// The dedicated local operator can opt in to bounded tick phase measurements.
startServer.supportsTickPhases = true;
