import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { openStashWorld } from '../harness/stash-world.mjs';
import { openContainers } from '../src/containers.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';

const host = '127.0.0.1';
const accounts = Object.fromEntries(['alpha','bravo','spectator'].map((id) => [id,randomBytes(32).toString('hex')]));
const anchor = cordonSpawn(0);
const level = anchor.level;
const backpack = {section:'itm_backpack',count:1,ammo:0,condition:1};

async function waitFor(value, what) {
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    const result = value();
    if (result) return result;
    await sleep(10);
  }
  assert.fail('Timed out waiting for ' + what);
}

async function fixture(t, { enabled = true, travel = false, withdrawals } = {}) {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(join(workspace,'.stash-network-test-'));
  assert.equal(dirname(root),workspace);
  const dbPath = join(root,'world.sqlite');
  const db = new DatabaseSync(dbPath);
  const sockets = new Set(), gates = [];
  let server;
  t.after(async () => {
    for (const gate of gates) gate.release();
    for (const socket of sockets) socket.destroy();
    try { await server?.close(); }
    finally { db.close(); rmSync(root,{recursive:true,force:true}); }
  });
  const world = openWorld(db);
  const character = Object.fromEntries(Object.keys(accounts).map((id) => [id,world.character(id).id]));
  const bags = {alpha:randomUUID(),bravo:randomUUID(),spectator:randomUUID()};
  const inventory = openInventory(db,{isStockSection:(section) => section === 'itm_backpack'});
  for (const id of Object.keys(bags)) {
    const pose = {...anchor,id,...(id === 'bravo' && {x:anchor.x+8})};
    world.checkpoint([{characterId:character[id],pose}]);
    inventory.grant(character[id],bags[id],backpack);
  }

  const calls = [], native = new Map(), checked = [];
  const hold = () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const gate = {entered:entered.promise,release:release.resolve,async block() {
      entered.resolve();
      await release.promise;
    }};
    gates.push(gate);
    return gate;
  };
  let snapshots = 0, probe, snapshot, custody = true;
  const worker = {
    async send(op, ref) {
      calls.push([op,ref]);
      if (op === 'probe') {
        await probe?.block();
        return {status:'anchor',position:{...ref.position,gameVertex:7,levelVertex:9}};
      }
      if (op === 'create' && !native.has(ref.containerId))
        native.set(ref.containerId,{status:'ready',nativeId:100,position:{...ref.position,gameVertex:7,levelVertex:9},items:[]});
      return native.get(ref.containerId) ?? {status:'missing'};
    },
    async snapshot() {
      await snapshot?.block();
      return {stem:'save-' + ++snapshots};
    },
  };
  const privatePlacement = {
    withdrawals,enabled,playerIds:['alpha','bravo'],placement:() => anchor,
    reachable(live) { checked.push([live.id,live.characterId,live.pose]); return true; },
    canSpend:() => custody,
    workerFor:() => worker,
    openAuthority(connection, options) {
      assert.equal(options.worldId,world.worldId);
      return openStashWorld(connection,options);
    },
  };
  server = await startServer({host,port:0,accounts,dbPath,playtest:true,stashPlacement:privatePlacement,
    ...(travel && {
      zones:{levels:[level,'l02_garbage'],ensure:async () => {}},
      portals:{destination:(_, target) => ({...anchor,level:target})},
    }),
  });

  async function peer(id, token = accounts[id], run) {
    const socket = net.connect({host,port:server.port});
    sockets.add(socket);
    const closed = new Promise((resolve) => socket.on('close',resolve));
    const frames = [];
    createInterface({input:socket,crlfDelay:Infinity}).on('line',(line) => frames.push(JSON.parse(line)));
    await once(socket,'connect');
    socket.on('error',() => socket.destroy());
    let seq=0;
    function send(frame) { socket.write(JSON.stringify(frame) + '\n'); }
    if (id) send({type:'join',v:1,id,token,build:PLAYTEST,level,x:300,y:1,z:400,
      ...(run && {liveWorld:true,pm:true,run})});
    const matching = (type, matches = () => true) => frames.find((frame) => frame.type === type && matches(frame));
    return { frames, matching, send, closed,
      close: () => { socket.destroy(); return closed; },
      next: (type, matches) => waitFor(() => matching(type,matches),type),
      scene(stash, extra) {
        send({type:'scene',seq:seq++,...(run && {restored:true}),inventory:{weapon:'wpn_pm',hp:1,loaded:8,reserve:0},
          actions:[],stash,...extra});
      },
    };
  }
  return { server, db, calls, checked, peer, bags, character, world, native,
    spend: (id = 'alpha') => inventory.depletion.hasConsumption(bags[id]),
    denyCustody() { custody=false; }, admitCustody() { custody=true; },
    holdProbe() { probe=hold();return probe; }, holdSave() { snapshot=hold();return snapshot; },
  };
}

test('stash TCP is opt-in and an ordinary scene never loads or spends from the authority when disabled', async (t) => {
  await assert.rejects(startServer({accounts,playtest:true,port:0,stashPlacement:{enabled:true}}),/persistent playtest/);
  const f = await fixture(t,{enabled:false});
  const alpha = await f.peer('alpha');
  await alpha.next('welcome');
  alpha.scene({request:'disabled',backpackId:f.bags.alpha,revision:0});
  await alpha.next('scene');
  alpha.send({type:'ping'});
  await alpha.next('pong');
  assert.equal(alpha.matching('stash-result'),undefined);
  assert.ok(!f.spend());
  assert.equal(f.db.prepare("SELECT name FROM sqlite_schema WHERE name='test_native_stashes'").get(),undefined);
});

test('authenticated stash TCP uses accepted pose and existing custody, then returns one durable placement', async (t) => {
  const f = await fixture(t);
  const bad = await f.peer('alpha','f'.repeat(64));
  assert.equal((await bad.next('error')).code,'AUTH');
  const stranger = await f.peer();
  stranger.scene({request:'unjoined',backpackId:f.bags.alpha,revision:0});
  assert.equal((await stranger.next('error')).code,'PROTOCOL');
  const alpha = await f.peer('alpha');
  const welcome = await alpha.next('welcome');
  const bravo = await f.peer('bravo');
  await bravo.next('welcome');
  const spectator = await f.peer('spectator');
  await spectator.next('welcome');
  const input = {request:'deploy',backpackId:f.bags.alpha,revision:0};
  async function denied(client, field, code) {
    client.scene(field);
    assert.equal((await client.next('stash-result',(m) => m.request === field.request)).code,code);
  }

  spectator.scene({...input,request:'outside-allowlist',backpackId:f.bags.spectator});
  await spectator.next('scene');
  spectator.send({type:'ping'});
  await spectator.next('pong');
  assert.equal(spectator.matching('stash-result'),undefined);
  await denied(bravo,{...input,request:'wrong-owner'},'STASH_BACKPACK_UNAVAILABLE');
  await denied(bravo,{...input,backpackId:f.bags.bravo,request:'too-far'},'STASH_OUT_OF_REACH');
  await denied(alpha,{...input,request:'forged',x:anchor.x},'INVALID_STASH_REQUEST');
  await denied(alpha,{...input,request:'wrong-revision',revision:4},'STASH_BACKPACK_UNAVAILABLE');
  f.denyCustody();
  await denied(alpha,{...input,request:'no-custody'},'STASH_BACKPACK_UNAVAILABLE');
  f.admitCustody();
  assert.deepEqual(f.calls,[]);
  assert.ok(!f.spend() && !f.spend('bravo') && !f.spend('spectator'));

  alpha.send({type:'move',seq:1,x:anchor.x+1,y:anchor.y,z:anchor.z});
  const save = f.holdSave();
  alpha.scene(input,{level:'l02_garbage',x:999,y:999,z:999});
  await save.entered;
  assert.ok(f.spend());
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory_containers').get().count,0);
  assert.equal(alpha.matching('stash-result',(m) => m.request === input.request),undefined);
  alpha.scene(input);
  alpha.send({type:'ping'});
  await alpha.next('pong');
  assert.equal(alpha.matching('stash-result',(m) => m.request === input.request),undefined);
  save.release();
  const result = await alpha.next('stash-result',(m) => m.request === input.request);
  assert.deepEqual(result,{type:'stash-result',request:input.request,ok:true,
    container:{worldId:f.world.worldId,level,containerId:result.container.containerId,revision:0},
    position:{level,x:anchor.x,y:anchor.y,z:anchor.z}});
  const check = f.checked.find(([id]) => id === 'alpha');
  assert.equal(check[1],welcome.characterId);
  assert.equal(check[2].x,anchor.x+1);
  assert.equal(f.calls[0][1].worldId,f.world.worldId);
  assert.equal(f.calls[0][1].position.level,level);
  assert.equal(f.db.prepare('SELECT checkpoint FROM test_native_stashes').get().checkpoint,'save-2');

  await alpha.close();
  await waitFor(() => f.server.stats().online === 2,'first alpha disconnect');
  const resumed = await f.peer('alpha');
  assert.equal((await resumed.next('welcome')).characterId,welcome.characterId);
  resumed.scene(input);
  assert.deepEqual(await resumed.next('stash-result'),result);
  assert.equal(f.calls.filter(([op]) => op === 'create').length,1);
  assert.deepEqual({...f.db.prepare('SELECT item_id,units FROM inventory_consumption').get()},
    {item_id:f.bags.alpha,units:1});
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory_consumption').get().count,1);
});

test('invalid and downed scenes do not dispatch, and a disconnected socket cannot spend after preflight', async (t) => {
  const f = await fixture(t);
  const alpha = await f.peer('alpha');
  const welcome = await alpha.next('welcome');
  const input = {request:'deploy',backpackId:f.bags.alpha,revision:0};
  alpha.scene(input,{inventory:null});
  alpha.send({type:'ping'});
  await alpha.next('pong');
  assert.deepEqual(f.calls,[]);

  const probe = f.holdProbe();
  alpha.scene(input);
  await probe.entered;
  await alpha.close();
  await waitFor(() => f.server.stats().online === 0,'alpha disconnect');
  const resumed = await f.peer('alpha');
  assert.equal((await resumed.next('welcome')).characterId,welcome.characterId);
  resumed.scene(input);
  assert.equal((await resumed.next('stash-result')).code,'STASH_BUSY');
  probe.release();
  resumed.scene(input,{inventory:{weapon:'wpn_pm',hp:0.05,loaded:8,reserve:0},
    actions:[{seq:1,type:'down',id:'alpha',count:0}]});
  await resumed.next('scene',(frame) => frame.down);
  resumed.send({type:'ping'});
  await resumed.next('pong');
  assert.deepEqual(f.calls.map(([op]) => op),['probe']);
  assert.ok(!f.spend());
});

test('round-trip travel invalidates the old stash handle even on the original map', async (t) => {
  const f = await fixture(t,{travel:true});
  const alpha = await f.peer('alpha');
  await alpha.next('welcome');
  const input = {request:'deploy',backpackId:f.bags.alpha,revision:0};
  const probe = f.holdProbe();
  alpha.scene(input);
  await probe.entered;
  alpha.send({type:'travel',level:'l02_garbage'});
  assert.equal((await alpha.next('zone',(frame) => frame.spawn.level === 'l02_garbage')).accepted,true);
  alpha.send({type:'travel',level});
  assert.equal((await alpha.next('zone',(frame) => frame.spawn.level === level)).accepted,true);
  alpha.scene(input);
  assert.equal((await alpha.next('stash-result')).code,'STASH_BUSY');
  probe.release();
  // Let the released worker preflight and authority resume before the next request.
  await nextTurn();
  assert.deepEqual(f.calls.map(([op]) => op),['probe']);
  assert.ok(!f.spend());
  alpha.scene({...input,request:'after-travel'});
  assert.equal((await alpha.next('stash-result',(frame) => frame.request === 'after-travel')).ok,true);
  assert.ok(f.spend());
});

test('shutdown drains an already-paid placement before closing its SQLite connection', async (t) => {
  const f = await fixture(t);
  const alpha = await f.peer('alpha');
  await alpha.next('welcome');
  const save = f.holdSave();
  alpha.scene({request:'deploy',backpackId:f.bags.alpha,revision:0});
  await save.entered;
  assert.ok(f.spend());
  const stopped = f.server.close();
  await alpha.closed;
  assert.equal(alpha.matching('stash-result'),undefined);
  assert.equal(f.db.prepare('SELECT checkpoint FROM test_native_stashes').get().checkpoint,null);
  save.release();
  await stopped;
  assert.equal(f.db.prepare('SELECT checkpoint FROM test_native_stashes').get().checkpoint,'save-2');
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory_containers').get().count,1);
});

test('authenticated scene takes an existing stock lot once, rejects forged ownership and fences stale views', async t => {
  let authorize, retired, saves=0, dispatches=0;
  const itemId=randomUUID();
  const stock={section:'bandage',count:1,condition:1,ammo:0};
  const channel={
    epoch:randomUUID(),
    async retire(command) {
      assert.equal(command.itemId,itemId);
      assert.equal(command.itemNativeId,101);
      assert.equal(command.characterId,f.character.alpha);
      assert.equal(authorize(command),true);
      dispatches++;
      retired={...command,status:'retired'};
      f.native.get(command.containerId).items=[];
      return 'pending';
    },
    async observe(){return retired;},
    async snapshot(){return {stem:'retired_'+ ++saves};},
  };
  const f=await fixture(t,{withdrawals:{enabled:true,bindAuthorization:fn=>{authorize=fn;},nativeFor:()=>channel}});
  const run=randomUUID();
  const alpha=await f.peer('alpha',undefined,run);
  await alpha.next('welcome');
  const bravo=await f.peer('bravo',undefined,randomUUID());
  await bravo.next('welcome');
  alpha.scene({request:'deploy',backpackId:f.bags.alpha,revision:0});
  const {container}=await alpha.next('stash-result',m=>m.request==='deploy');
  const {containerId}=container;
  const ledger=openContainers(f.db,{authorize:()=>true});
  const gear=openInventory(f.db,{isStockSection:name=>name==='bandage'});
  gear.grant(f.character.alpha,itemId,stock);
  ledger.transfer(f.character.alpha,'seed-test-lot',[{itemId,revision:0,from:{characterId:f.character.alpha},to:container}]);
  f.native.get(containerId).items=[{id:itemId,nativeId:101,section:stock.section,condition:1}];
  const input={action:'take',containerId,containerRevision:1,itemId,itemRevision:1,request:randomUUID()};
  async function send(peer,extra={}) {
    const req={...input,...extra};
    peer.scene(req);
    return peer.next('stash-result',m=>m.request===req.request);
  }
  assert.equal((await send(bravo,{request:randomUUID()})).code,'STASH_OUT_OF_REACH');
  assert.equal((await send(alpha,{request:randomUUID(),characterId:f.character.bravo})).code,'INVALID_STASH_CLAIM');
  assert.equal(dispatches,0);
  const accepted=await send(alpha);
  assert.equal(accepted.ok,true,JSON.stringify(accepted));
  assert.equal(accepted.item.id,itemId);
  assert.equal(accepted.item.nativeId,undefined);
  assert.equal(saves,2);
  await alpha.close();
  const returning=await f.peer('alpha',undefined,run);
  await returning.next('welcome');
  assert.deepEqual(await send(returning),accepted);
  const offer=await returning.next('scene',m=>m.rewards?.some(r=>r.section==='bandage'));
  const lot=offer.rewards.find(r=>r.section==='bandage');
  assert.notEqual(lot.id,itemId);
  returning.scene(undefined,{received:[lot.id]});
  const ack=await returning.next('scene',m=>m!==offer);
  assert.ok(!ack.rewards?.some(r=>r.section==='bandage'));
  assert.equal(dispatches,1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM stash_claim_delivery WHERE item_id=? AND character_id=?').get(itemId,f.character.alpha).n,1);
});
