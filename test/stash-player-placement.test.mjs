import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { openStashPlacementBridge } from '../harness/stash-placement.mjs';
import { openStashPlayerPlacement } from '../harness/stash-player-placement.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';

const host = '127.0.0.1';
const anchor = cordonSpawn(0);
const stock = {section:'itm_backpack',count:1,ammo:0,condition:1};
const bag = {actorNativeId:0,bagNativeId:21,nativeName:'itm_backpack0021'};
const bridgeScope = ({worldId,characterId,level,generation}) => ({worldId,characterId,level,generation});

async function until(get, description) {
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    const result = get();
    if (result) return result;
    await pause(10);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test('a player spends their exact acknowledged backpack and reopens the same worker stash after reconnect', {timeout:10000}, async t => {
  const directory = mkdtempSync(join(process.cwd(), '.stash-player-placement-'));
  const dbPath = join(directory, 'world.sqlite');
  const journalPath = join(directory, 'client.sqlite');
  const accounts = Object.fromEntries(['alpha', 'bravo'].map(id => [id,randomBytes(32).toString('hex')]));
  let db = new DatabaseSync(dbPath);
  const world = openWorld(db);
  const ids = Object.fromEntries(Object.keys(accounts).map(id => [id,world.character(id).id]));
  for (const id of Object.keys(ids)) world.checkpoint([{characterId:ids[id],pose:{...anchor,id}}]);
  const inventory = openInventory(db, {isStockSection:section => section === stock.section});
  const backpackId = randomUUID(), otherLot = randomUUID();
  inventory.grant(ids.alpha, backpackId, stock);
  inventory.grant(ids.alpha, otherLot, stock);

  const admissions = new Map(), sockets = new Set();
  const finishSnapshot = Promise.withResolvers();
  let server, bridge, controller, sourceAvailable = true, releases = 0, ownerSaves = 0;
  let created, persisted, creates = 0, workerSaves = 0;
  function worker(pid, restore) {
    const channel = {
      async send(operation, command) {
        if (operation === 'probe') return {status:'anchor',position:command.position};
        if (operation === 'create') {
          creates++;
          assert.equal(ownerSaves, 2);
          assert.deepEqual({...db.prepare('SELECT item_id,units FROM inventory_consumption').get()}, {item_id:backpackId,units:1});
          created = {...command,status:'ready',nativeId:90,items:[]};
        }
        const box = restore ? persisted : created;
        assert.equal(command.containerId, box.containerId);
        assert.equal(command.worldId, box.worldId);
        return box;
      },
      async snapshot() {
        assert(!restore, 'The restarted box only needs inspection');
        workerSaves++;
        if (workerSaves === 2) {
          await finishSnapshot.promise;
          persisted = structuredClone(created);
        }
        return {stem:`worker_${workerSaves}`};
      },
    };
    return {pid,channel};
  }
  let endpoint = worker(201, false);
  function openController() {
    return openStashPlayerPlacement(db, {
      disposable:true,worldId:world.worldId,playerIds:Object.keys(accounts),
      admissionFor:id => admissions.get(id), exclusive:() => sourceAvailable,
      workerFor:level => level === anchor.level ? endpoint : undefined,
      placement:() => anchor,reachable:() => true,
    });
  }
  async function launch() {
    controller = openController();
    server = await startServer({host,port:0,accounts,dbPath,playtest:true,stashPlacement:controller.stashPlacement});
  }
  async function peer(id) {
    const socket = net.connect({host,port:server.port});
    sockets.add(socket);
    const closed = once(socket, 'close');
    const frames = [];
    createInterface({input:socket,crlfDelay:Infinity}).on('line', line => frames.push(JSON.parse(line)));
    await once(socket, 'connect');
    const send = frame => socket.write(JSON.stringify(frame) + '\n');
    send({type:'join',v:1,id,token:accounts[id],build:PLAYTEST,...anchor});
    const next = (type, request) => until(() => frames.find(frame => frame.type === type &&
      (request === undefined || frame.request === request)), request ?? type);
    const welcome = await next('welcome');
    const scope = {active:true,worldId:welcome.worldId,characterId:welcome.characterId,level:anchor.level,
      generation:randomUUID(),processEpoch:randomUUID(),run:randomUUID()};
    admissions.set(id, scope);
    let sequence=0;
    return {scope,frames,next,send(scene) {
      send({type:'scene',seq:sequence++,inventory:{weapon:'wpn_pm',hp:1,loaded:8,reserve:0},actions:[],stash:scene});
    }, async close() {
      admissions.delete(id);
      socket.destroy();
      await closed;
    }};
  }
  t.after(async () => {
    finishSnapshot.resolve();
    for (const socket of sockets) socket.destroy();
    try { await bridge?.close(); await server?.close(); }
    finally { db.close(); rmSync(directory, {recursive:true,force:true,maxRetries:3}); }
  });

  await launch();
  const alpha = await peer('alpha'), rival = await peer('bravo');
  assert.equal(alpha.scope.characterId, ids.alpha);
  const binding = {...alpha.scope,...bag,backpackId,revision:0};
  const owner = {pid:101,scope:alpha.scope,
    async retire(command) {
      assert(controller.fencesProjection(command.backpackId));
      assert.equal(command.backpackId, backpackId);
      assert.equal(inventory.depletion.hasConsumption(backpackId), false);
      releases++;
      return 'pending';
    },
    async observe(command) { return {...command,status:'retired'}; },
    async checkpoint() { return {stem:`player_${++ownerSaves}`}; },
  };
  const delivery = world.liveInventory(ids.alpha, alpha.scope.run);
  assert.equal(delivery.next().length, 2);
  assert.equal(controller.registerProjection('alpha', owner, binding), false);
  delivery.acknowledge([backpackId]);
  assert.equal(controller.registerProjection('alpha', {...owner,pid:endpoint.pid}, binding), false);
  assert.equal(controller.registerProjection('bravo', owner, binding), false);
  assert.equal(controller.registerProjection('alpha', owner, binding), true);
  assert.equal(controller.fencesProjection(backpackId), true);
  assert.equal(controller.fencesProjection(otherLot), false);

  const payload = {request:'player-placement',backpackId,revision:0};
  rival.send(payload);
  assert.equal((await rival.next('stash-result', payload.request)).code, 'STASH_BACKPACK_UNAVAILABLE');
  alpha.send({...payload,request:'invented-quantity',count:1});
  assert.equal((await alpha.next('stash-result', 'invented-quantity')).code, 'INVALID_STASH_REQUEST');
  alpha.send({...payload,request:'before-retirement'});
  assert.equal((await alpha.next('stash-result', 'before-retirement')).code, 'STASH_BACKPACK_UNAVAILABLE');
  const hooks = controller.bridgeHooks('alpha');
  assert.equal(hooks.resolveCustody({...binding,request:payload.request,generation:randomUUID()}), undefined);

  let bridgeError;
  bridge = openStashPlacementBridge({disposable:true,journalPath,...hooks,onError:error => { bridgeError = error; }});
  bridge.stash.session(bridgeScope(alpha.scope));
  bridge.stash.attach(`header\nstash-intent ${payload.request} 0 21 ${bag.nativeName}\nEND\n`, {seq:1}, 10000, true);
  await until(() => {
    if (bridgeError) throw bridgeError;
    return bridge.stash.rows().some(line => line.startsWith('stash-arm '));
  }, 'retired backpack approval');
  assert.equal(inventory.depletion.hasConsumption(backpackId), false);
  const line = `header\nstash-payload ${payload.request} ${backpackId} 0\nEND\n`;
  const outgoing = {seq:2};
  bridge.stash.attach(line, outgoing, 10000, true);
  assert.deepEqual(outgoing.stash, payload);

  sourceAvailable = false;
  alpha.send(payload);
  assert.equal((await alpha.next('stash-result', payload.request)).code, 'STASH_BACKPACK_UNAVAILABLE');
  assert.equal(creates, 0);
  assert.equal(inventory.depletion.hasConsumption(backpackId), false);
  sourceAvailable = true;
  alpha.send(payload);
  await until(() => workerSaves === 2, 'the placement worker reaches its second save');
  assert.equal(db.prepare('SELECT checkpoint FROM test_native_stashes').get().checkpoint, null);
  await alpha.close();
  await rival.close();
  await until(() => server.stats().online === 0, 'first session closes');
  finishSnapshot.resolve();
  await server.close();
  await bridge.close();
  assert.deepEqual(alpha.frames.filter(frame => frame.request === payload.request && frame.ok), []);
  assert.equal(db.prepare('SELECT checkpoint FROM test_native_stashes').get().checkpoint, 'worker_2');

  db.close();
  db = new DatabaseSync(dbPath);
  sourceAvailable = false;
  endpoint = worker(301, true);
  await launch();
  const resumed = await peer('alpha');
  assert.equal(resumed.scope.characterId, alpha.scope.characterId);
  assert.notEqual(resumed.scope.generation, alpha.scope.generation);
  assert(controller.fencesProjection(backpackId));
  resumed.send({...payload,request:'changed-request'});
  assert.equal((await resumed.next('stash-result', 'changed-request')).code, 'STASH_BACKPACK_UNAVAILABLE');
  const impostor = await peer('bravo');
  impostor.send(payload);
  assert.equal((await impostor.next('stash-result', payload.request)).code, 'STASH_BACKPACK_UNAVAILABLE');

  bridge = openStashPlacementBridge({disposable:true,journalPath,...controller.bridgeHooks('alpha')});
  bridge.stash.session(bridgeScope(resumed.scope));
  assert(bridge.stash.rows().includes(`stash-resume ${payload.request} ${backpackId} 0`));
  const replay = {seq:1};
  bridge.stash.attach(line, replay, 10000, true);
  resumed.send(replay.stash);
  const result = await resumed.next('stash-result', payload.request);
  assert.equal(result.ok, true);
  assert.equal(result.container.containerId, persisted.containerId);
  assert(bridge.stash.receive(result));
  assert.equal(creates, 1);
  assert.equal(releases, 1);
  assert.equal(workerSaves, 2);
  assert.deepEqual(db.prepare('SELECT item_id,units FROM inventory_consumption').all().map(row => ({...row})),
    [{item_id:backpackId,units:1}]);
  const restoredGear = openWorld(db).liveInventory(ids.alpha, resumed.scope.run);
  assert.deepEqual(restoredGear.next().map(lot => lot.id), [otherLot]);
});
