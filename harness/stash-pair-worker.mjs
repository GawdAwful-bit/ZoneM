import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn, validPosition, validYaw } from '../src/world.mjs';
import { openCustodyLiveChannel, stageCustodyLive } from './custody-live.mjs';
import { openStashCustody } from './stash-custody.mjs';
import { openStashWorker, openStashWorld, stageStashHost } from './stash-world.mjs';
import { openPairedStashTakeWorker, stageStashTakeWorker } from './stash-take-worker.mjs';

const level = 'l01_escape';
const stock = Object.freeze({ section: 'itm_backpack', count: 1, ammo: 0, condition: 1 });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const worldKey = /^[a-f0-9]{32}$/;
const scopeKeys = ['worldId', 'characterId', 'generation', 'processEpoch', 'run', 'level'];
const bindingKeys = [...scopeKeys, 'actorNativeId', 'bagNativeId', 'nativeName', 'backpackId', 'revision'];
const nativePlans = new WeakSet();
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const point = (p) => p?.level === level && validPosition(p);
const same = (keys, a, b) => keys.every((key) => a?.[key] === b[key]);

function requireWorker(host, disposable) {
  assert(disposable === true && typeof host?.snapshot === 'function' && host.child &&
    typeof host.dir === 'string' &&
    host.child.exitCode == null && host.child.signalCode == null && entry(host.dir)?.isDirectory() &&
    basename(host.dir) === 'zonem' && basename(dirname(host.dir)) === 'appdata' &&
    entry(join(host.dir, '..', '..', '.zonem-host'))?.isFile(),
  'Use a running, provisioned disposable worker with persistence enabled');
}

export function stageStashPairWorker(root, { disposable, take=false } = {}) {
  assert(typeof take==='boolean','Choose native Take staging explicitly');
  const unstageStash = stageStashHost(root, { disposable });
  let unstageCustody, unstageTake;
  try {
    unstageCustody = stageCustodyLive(resolve(root));
    if (take) unstageTake=stageStashTakeWorker(root,{disposable});
    return () => {
      try { unstageTake?.(); }
      finally { try { unstageCustody(); } finally { unstageStash(); } }
    };
  } catch (error) {
    try { unstageCustody?.(); } finally { unstageStash(); }
    throw error;
  }
}

function midpoint(a, b) {
  return { level, x: (a.x+b.x)/2, y: (a.y+b.y)/2, z: (a.z+b.z)/2 };
}

function viewable(feet, anchor, geometry) {
  if (!point(feet) || !point(anchor)) return false;
  const horizontal = Math.hypot(feet.x-anchor.x, feet.z-anchor.z);
  if (horizontal < 0.60 || Math.abs(feet.y-anchor.y) > 0.45) return false;
  const eye = { ...feet, y: feet.y + 1.60 };
  const center = { ...anchor, y: anchor.y + 0.20 };
  return distance(eye,center) <= 2.25 && (!geometry || geometry.clearShot(eye,center) === true);
}

async function probe(bridge, worldId, position, signal) {
  signal?.throwIfAborted();
  const reply = await bridge.send('probe', { worldId, containerId: randomUUID(), position });
  signal?.throwIfAborted();
  if (reply.status === 'anchor' && point(reply.position) && distance(position,reply.position) <= 0.45)
    return { ...reply.position };
  if (reply.status !== 'anchor' && reply.status !== 'invalid_anchor')
    throw Error('Paired stash worker could not probe the Cordon anchor: ' + reply.status);
}

async function checkLayout(bridge, worldId, poses, proposed, geometry, signal) {
  const anchor = await probe(bridge,worldId,proposed,signal);
  if (!anchor || !poses.every((pose) => viewable(pose,anchor,geometry))) return;
  for (const feet of poses) {
    const floor = await probe(bridge,worldId,feet,signal);
    if (!floor || Math.abs(floor.y-feet.y) > 0.25) return;
  }
  return anchor;
}

export async function planStashPairWorker({
  host, worldId, disposable, signal, geometry, poses = [cordonSpawn(0), cordonSpawn(1)],
} = {}, { connectStash = openStashWorker } = {}) {
  requireWorker(host,disposable);
  assert(worldKey.test(worldId) && Array.isArray(poses) && poses.length === 2 && poses.every(point) &&
    (!geometry || typeof geometry.clearShot === 'function'), 'Invalid paired stash layout inputs');
  const bridge = connectStash(host,{ level });
  const spawn = midpoint(cordonSpawn(0),cordonSpawn(1));
  try {
    const initial = await checkLayout(bridge,worldId,poses,midpoint(...poses),geometry,signal);
    if (initial) {
      const plan = Object.freeze({ worldId, anchor: Object.freeze(initial),
        poses: Object.freeze(poses.map((pose) => Object.freeze({ ...pose }))), reposition: false });
      nativePlans.add(plan);
      return plan;
    }
    for (const [dx,dz] of [[0,0],[0,0.8],[0,-0.8],[0.8,0],[-0.8,0]]) {
      const anchor = await probe(bridge,worldId,{ ...spawn, x: spawn.x+dx, z: spawn.z+dz },signal);
      if (!anchor) continue;
      for (const [x,z] of [[1.05,0],[0,1.05]]) {
        const feet = [];
        for (const side of [1,-1]) {
          const p = await probe(bridge,worldId,{ ...anchor, x: anchor.x+x*side, z: anchor.z+z*side },signal);
          if (!p || !viewable(p,anchor,geometry)) break;
          feet.push(Object.freeze({ ...p, yaw: Math.atan2(p.x-anchor.x,anchor.z-p.z) }));
        }
        if (feet.length === 2) {
          const plan = Object.freeze({ worldId, anchor: Object.freeze(anchor),
            poses: Object.freeze(feet), reposition: true });
          nativePlans.add(plan);
          return plan;
        }
      }
    }
    throw Error('No shared native stash floor and view range near the stock Cordon spawns');
  } finally {
    await bridge.close();
  }
}

function databasePath(database) {
  assert(typeof database === 'string' && entry(resolve(database))?.isFile(),
    'Expected the private playtest world database');
  return realpathSync(database);
}

function verifyCharacters(db, worldId, clients) {
  assert.equal(db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value,worldId,
    'The private world database differs from the live admission');
  const character = db.prepare('SELECT character_id FROM characters WHERE player=?');
  for (const { id, characterId } of clients)
    assert.equal(character.get(id)?.character_id,characterId,'The authenticated character has no matching checkpoint');
}

export function checkpointStashPairPoses({
  database, plan, clients, disposable, serverStopped,
} = {}) {
  assert(disposable === true && serverStopped === true && nativePlans.has(plan) && plan.reposition &&
    Array.isArray(clients) && clients.length === 2 && new Set(clients.map((c) => c.id)).size === 2,
  'Reposition only a checked pair after the private server has stopped');
  const participants = clients.map(({ id, welcome }, i) => {
    assert(welcome?.id === id && welcome.worldId === plan.worldId && uuid.test(welcome.characterId) &&
      validYaw(plan.poses[i]), 'The reposition pair differs from the private admissions');
    return { id, characterId: welcome.characterId, pose: { ...plan.poses[i], id } };
  });
  const db = new DatabaseSync(databasePath(database));
  try {
    verifyCharacters(db,plan.worldId,participants);
    openWorld(db).checkpoint(participants);
  } finally {
    db.close();
  }
}

function mailboxText(mailbox, name, limit) {
  const path = join(mailbox,name);
  try {
    const stat = entry(path);
    if (stat?.isFile() && stat.size <= limit) return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error;
  }
}

function sceneGeneration(mailbox) {
  const frame = mailboxText(mailbox,'scene.txt',65536);
  if (!frame?.endsWith('\nEND\n')) return;
  return /^(\S+) \d+ \d+ \d+ \d+\n/.exec(frame)?.[1];
}

function admittedClient(client) {
  const { id, welcome, welcomes, retries, arrival } = client;
  assert(welcome?.id === id && worldKey.test(welcome.worldId) && uuid.test(welcome.characterId) &&
    welcome.spawn?.level === level && Number.isSafeInteger(welcomes) && welcomes > 0 &&
    entry(client.dir)?.isDirectory(), 'Expected an authenticated Cordon playtest client');
  const mailbox = realpathSync(client.dir);
  const generation = sceneGeneration(mailbox);
  assert(uuid.test(generation), 'No live replica scene generation for ' + id);
  const admission = Object.freeze({ worldId: welcome.worldId, characterId: welcome.characterId, level, generation });
  function live() {
    const state = client.state;
    const pose = state?.players?.find((p) => p.id === id);
    if (client.exited || client.welcome !== welcome || client.welcomes !== welcomes || client.retries !== retries ||
        client.arrival !== arrival || !point(client.actor) || client.scene?.down !== false ||
        !Number.isSafeInteger(state?.ack) || state.ack < 1 || !pose ||
        !point({ ...pose, level }) || !validYaw(pose) || distance(client.actor,pose) > 0.55 ||
        mailboxText(mailbox,'test.flag',1024) === undefined ||
        mailboxText(mailbox,'replica.txt',8) !== 'client' || mailboxText(mailbox,'link.txt',32) !== 'online' ||
        sceneGeneration(mailbox) !== generation) return;
    return { active: true, characterId: admission.characterId, pose: { ...pose, level, id } };
  }
  return { id, mailbox, admission, live };
}

function openFixtureDatabase(source, worldId, participants) {
  const path = join(dirname(source),'stash-pair-' + randomUUID() + '.sqlite');
  writeFileSync(path,'',{ flag: 'wx' });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    openWorld(db);
    db.prepare("UPDATE world_meta SET value=? WHERE key='world_id'").run(worldId);
    const world = openWorld(db);
    world.checkpoint(participants);
    return { db, world, path };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function openStashPairWorker({
  host, clients, database, disposable, signal, geometry, plan, serverWorld = false, take=false, authorizeTake,
} = {}, { connectStash = openStashWorker, connectCustody = openCustodyLiveChannel, connectTake=openPairedStashTakeWorker } = {}) {
  requireWorker(host,disposable);
  signal?.throwIfAborted();
  assert(typeof serverWorld === 'boolean','Choose explicitly whether to seed the server world');
  assert(typeof take==='boolean' && (!take || (serverWorld && typeof authorizeTake==='function')),
    'Paired Take requires the admitted server world and its native claim permit');
  assert(Array.isArray(clients) && clients.length === 2 && (!geometry || typeof geometry.clearShot === 'function'),
    'A stash pair needs two admitted private clients');
  const pair = clients.map(admittedClient);
  const worldId = pair[0].admission.worldId;
  assert(pair[1].admission.worldId === worldId && pair[0].id !== pair[1].id &&
    pair[0].admission.characterId !== pair[1].admission.characterId && pair[0].mailbox !== pair[1].mailbox &&
    (!plan || (nativePlans.has(plan) && plan.worldId === worldId)), 'Stash pair must share one private world');
  const initial = pair.map((participant) => participant.live());
  assert(initial.every(Boolean), 'Both clients need an accepted and unexpired native pose');
  const source = databasePath(database);
  const check = new DatabaseSync(source,{ readOnly: true });
  try { verifyCharacters(check,worldId,pair.map(({ id,admission }) => ({ id,characterId:admission.characterId }))); }
  finally { check.close(); }

  const bridge = connectStash(host,{ level });
  const reads = new Set();
  let fixture, channel, claimWorker, anchor, closing;
  function live(index) {
    if (closing || signal?.aborted || !pair[index]) return;
    const rows = pair.map((participant) => participant.live());
    if (rows.every((row) => row && viewable(row.pose,anchor,geometry))) return rows[index];
  }

  function close() {
    return closing ??= (async () => {
      await Promise.allSettled(reads);
      try { await claimWorker?.close(); }
      finally {
        try { await channel?.close(); }
        finally {
          try { await bridge.close(); }
          finally { fixture?.db.close(); }
        }
      }
    })();
  }

  try {
    const poses = initial.map(({ pose }) => pose);
    anchor = await checkLayout(bridge,worldId,poses,plan?.anchor ?? midpoint(...poses),geometry,signal);
    assert(anchor && live(0), 'No shared native stash anchor at the accepted poses. Plan and re-admit the private pair.');
    if (serverWorld) {
      const db = new DatabaseSync(source,{timeout:1000});
      fixture = {db,path:source};
      fixture.world = openWorld(db);
    } else fixture = openFixtureDatabase(source,worldId,initial);
    const { db, world } = fixture;

    const seedId = serverWorld ? 'stash-fixture-' + randomUUID().slice(0,18) : pair[0].id;
    const characterId = serverWorld ? world.character(seedId).id : pair[0].admission.characterId;
    if (serverWorld) world.checkpoint([{characterId,pose:{...initial[0].pose,id:seedId}}]);
    const scope = Object.freeze({ ...pair[0].admission, characterId, processEpoch: randomUUID(), run: randomUUID() });
    channel = connectCustody(host,scope,signal);
    const backpackId = randomUUID();
    const request = { request: 'paired-projection', backpackId, revision: 0 };
    const inventory = openInventory(db,{ isStockSection: (section) => section === stock.section });
    inventory.grant(scope.characterId,backpackId,stock);
    const delivery = world.liveInventory(scope.characterId,scope.run);
    assert.deepEqual(delivery.next(),[{ id: backpackId, ...stock }]);
    const binding = await channel.project({ backpackId, revision: 0 });
    assert(binding && same(scopeKeys,binding,scope) && binding.backpackId === backpackId &&
      binding.revision === 0,'The worker did not bind the isolated backpack delivery');
    delivery.acknowledge([backpackId]);
    assert.deepEqual(delivery.next(),[]);

    const runtime = {
      retire(command) {
        assert(custody.authorization(command),'Native retirement requires the committed custody reservation');
        return channel.retire(command);
      },
      observe: (command) => channel.observe(command),
      checkpoint: () => bridge.snapshot(),
    };
    const custody = openStashCustody(db,{
      enabled: true, worldId, timeout: 15_000,
      nativeFor: (command) => same(scopeKeys,command,scope) ? runtime : undefined,
      exclusive: (command) => same(bindingKeys,command,binding),
    });
    assert(custody.registerProjection(binding),'Unable to register exclusive native backpack custody');
    const proof = await custody.resolveCustody({ ...binding, request: request.request },{ signal });
    assert(proof?.exclusive && custody.holds(backpackId) && !inventory.depletion.hasConsumption(backpackId),
      'Native backpack retirement was not checkpointed before spending');

    const handles = [{},{}], seedHandle = {};
    function seedLive() {
      const owner = live(0);
      if (owner) return {...owner,characterId,pose:{...owner.pose,id:seedId}};
    }
    const reachable = ({pose},target) => distance(anchor,target)<=0.50 && viewable(pose,target,geometry);
    const stashes = openStashWorld(db,{
      enabled: true, worldId,
      liveSession: (handle) => handle === seedHandle ? seedLive() : live(handles.indexOf(handle)),
      placement: () => anchor,
      reachable,
      canSpend: custody.canSpend,
      workerFor: (map) => map === level ? bridge : undefined,
    });
    assert(custody.permitRequest(seedLive(),request),'The owner or their retired backpack is no longer admitted');
    const placed = await stashes.place(seedHandle,request);
    const stashId = placed.container.containerId;
    assert(inventory.depletion.hasConsumption(backpackId) && !placed.items.length,
      'The private fixture must spend one backpack and place an empty stash');
    if (take) claimWorker=await connectTake({db,host,placed,sourceCharacterId:characterId,authorize:authorizeTake,disposable,signal});
    const peers = pair.map(({ mailbox,admission },index) => ({
      mailbox, admission,
      async readApproved(id, received, { signal: readSignal } = {}) {
        readSignal?.throwIfAborted();
        assert(id === stashId && same(['worldId','characterId','level','generation'],received,admission) &&
          live(index),'The approved stash read is outside the live paired admission');
        const pending = stashes.read(handles[index],id);
        reads.add(pending);
        try {
          const result = await pending;
          readSignal?.throwIfAborted();
          assert(live(index) && (take || !result.items.length),'The requested stash is no longer an approved projection');
          return result;
        } finally { reads.delete(pending); }
      },
    }));
    const verified = await peers[1].readApproved(stashId,peers[1].admission,{ signal });
    assert.equal(verified.checkpoint,placed.checkpoint);
    const takeSetup=claimWorker && {
      expected:claimWorker.verifySeed([await peers[0].readApproved(stashId,peers[0].admission,{signal}),verified]),
      verify: (observed,options={})=>claimWorker.verify({...options,peers,observed,live}),
    };
    const network = serverWorld ? {
      reachable(session,target) {
        const viewer = pair.findIndex(peer => peer.id === session.id);
        return live(viewer)?.characterId === session.characterId && reachable(session,target);
      },
      workerFor: map => !closing && map === level ? bridge : undefined,
      ...(take && {nativeFor:map=>!closing ? claimWorker.nativeFor(map) : undefined}),
    } : undefined;
    return { peers, stashId, close, anchor: placed.position, fixtureDatabase: fixture.path, network, verified, take:takeSetup };
  } catch (error) {
    try { await close(); }
    catch (cleanup) { throw new AggregateError([error,cleanup],'Stash fixture failed and could not close'); }
    throw error;
  }
}
