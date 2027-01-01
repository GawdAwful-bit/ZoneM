import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openWorld } from '../src/persistence.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { createStashScene } from '../src/stash-scene.mjs';
import { privateStashUsePolicy } from '../harness/stash-use-live.mjs';
import {
  checkpointStashPairPoses, openStashPairWorker, planStashPairWorker, stageStashPairWorker,
} from '../harness/stash-pair-worker.mjs';

function fixture(t) {
  const root = mkdtempSync(join(resolve('.'),'.zonem-stash-pair-'));
  t.after(() => rmSync(root,{ recursive: true, force: true }));
  const worker = join(root,'worker');
  const dir = join(worker,'appdata','zonem');
  mkdirSync(dir,{ recursive: true });
  writeFileSync(join(worker,'.zonem-host'),'ZoneM host worker\n');
  const database = join(root,'world.sqlite');
  const db = new DatabaseSync(database);
  try {
    const world = openWorld(db);
    const clients = ['alpha','bravo'].map((id,index) => {
      const spawn = cordonSpawn(index);
      const characterId = world.character(id).id;
      const dir = join(root,id);
      mkdirSync(dir);
      writeFileSync(join(dir,'scene.txt'),randomUUID() + ' 1 0 0 0\nEND\n');
      writeFileSync(join(dir,'replica.txt'),'client');
      writeFileSync(join(dir,'link.txt'),'online');
      writeFileSync(join(dir,'test.flag'),'');
      world.checkpoint([{ characterId,pose: { ...spawn,id } }]);
      return { id, dir, welcome: { id,characterId,spawn,worldId: world.worldId },
        welcomes: 1, retries: 0, actor: spawn, scene: { down: false },
        state: { ack: 1,players: [{ ...spawn,id }] } };
    });
    const host = { dir, child: { exitCode: null }, snapshot() { throw Error('Unexpected direct snapshot'); } };
    return { database, clients, host, worker, disposable: true, worldId: world.worldId };
  } finally { db.close(); }
}

function emulateWorker({ floor = (position) => position } = {}) {
  const events = [];
  let box, snapshot = 0;
  const deps = {
    connectStash() {
      return {
        async send(op,{ position,containerId }) {
          events.push(op);
          if (op === 'probe') {
            const anchor = floor(position);
            return anchor ? { status: 'anchor',position: anchor } : { status: 'invalid_anchor' };
          }
          if (op === 'create') {
            assert.equal(box,undefined);
            box = { status: 'ready',nativeId: 37,position,items: [],containerId };
          }
          assert.equal(box?.containerId,containerId);
          return box;
        },
        async snapshot() {
          events.push('snapshot');
          return { stem: 'save_' + ++snapshot };
        },
        async close() { events.push('stash-close'); },
      };
    },
    connectCustody(_host,scope) {
      let binding, retired = false;
      return {
        async project(lot) {
          events.push('project');
          binding = { ...scope,...lot,actorNativeId: 5,bagNativeId: 12,nativeName: 'backpack0001' };
          return binding;
        },
        async retire(command) {
          events.push('retire');
          assert.equal(command.backpackId,binding.backpackId);
          retired = true;
          return 'pending';
        },
        async observe(command) {
          events.push('observe');
          if (retired) return { ...command,status: 'retired' };
        },
        close() { events.push('custody-close'); },
      };
    },
  };
  return { events,deps,setContents(items) { box.items = items; } };
}

test('staging reuses both native worker overlays and handles a partial conflict', (t) => {
  const { worker } = fixture(t);
  assert.throws(() => stageStashPairWorker(worker),/disposable provisioned worker/);
  const done = stageStashPairWorker(worker,{ disposable: true });
  const scripts = join(worker,'gamedata','scripts');
  const names = ['zonem_stash_host.script','zonem_stash_custody.script','zonem_custody_live.script'];
  assert(names.every((name) => existsSync(join(scripts,name))));
  done();
  assert(names.every((name) => !existsSync(join(scripts,name))));
  writeFileSync(join(scripts,names[2]),'existing');
  assert.throws(() => stageStashPairWorker(worker,{ disposable: true }),{ code: 'EEXIST' });
  assert(!existsSync(join(scripts,names[0])) && !existsSync(join(scripts,names[1])));
  assert(existsSync(join(scripts,names[2])));
});

test('isolates one lot, retires before placement and checks two separately admitted reads', async (t) => {
  const data = fixture(t);
  const { deps,events,setContents } = emulateWorker();
  const pair = await openStashPairWorker(data,deps);
  t.after(pair.close);
  assert.deepEqual(events,[
    'probe','probe','probe','project','retire','observe','snapshot','snapshot','observe',
    'probe','create','snapshot','snapshot','inspect','inspect','inspect',
  ]);
  const [alpha,bravo] = pair.peers;
  const view = await alpha.readApproved(pair.stashId,alpha.admission);
  assert.deepEqual(await bravo.readApproved(pair.stashId,bravo.admission),view);
  assert.equal(view.checkpoint,'save_4');
  assert.equal(view.container.worldId,data.worldId);
  assert.deepEqual(view.items,[]);
  assert(Math.abs(pair.anchor.x - (cordonSpawn(0).x + cordonSpawn(1).x)/2) < 0.001);
  await assert.rejects(alpha.readApproved(pair.stashId,bravo.admission),/outside the live/);
  await assert.rejects(alpha.readApproved(randomUUID(),alpha.admission),/outside the live/);
  setContents([{ id: randomUUID(),section: 'itm_backpack' }]);
  await assert.rejects(alpha.readApproved(pair.stashId,alpha.admission),
    { code: 'STASH_CONTENTS_UNVERIFIED' });
  setContents([]);
  writeFileSync(join(data.clients[1].dir,'scene.txt'),randomUUID() + ' 1 0 0 0\nEND\n');
  await assert.rejects(bravo.readApproved(pair.stashId,bravo.admission),/outside the live/);
  await pair.close();
  await pair.close();
  await assert.rejects(alpha.readApproved(pair.stashId,alpha.admission),/outside the live/);
  assert.deepEqual(events.slice(-2),['custody-close','stash-close']);

  const live = new DatabaseSync(data.database,{ readOnly: true });
  const ledger = new DatabaseSync(pair.fixtureDatabase,{ readOnly: true });
  try {
    assert.equal(live.prepare('SELECT count(*) AS n FROM inventory_items').get().n,0);
    assert.equal(live.prepare('SELECT count(*) AS n FROM projected_items').get().n,0);
    assert.equal(ledger.prepare('SELECT count(*) AS n FROM inventory_items').get().n,1);
    assert.equal(ledger.prepare('SELECT units FROM inventory_consumption').get().units,1);
    assert.equal(ledger.prepare('SELECT phase FROM test_stash_native_custody').get().phase,'retired');
    assert.equal(ledger.prepare('SELECT count(*) AS n FROM inventory_containers').get().n,1);
  } finally {
    live.close();
    ledger.close();
  }
});

test('rejects incompatible accepted poses before opening native custody and supports a private reposition', async (t) => {
  const data = fixture(t);
  const { deps,events } = emulateWorker();
  const player = data.clients[0].state.players[0];
  player.x += 12;
  data.clients[0].actor = { ...player };
  await assert.rejects(openStashPairWorker(data,deps),/No shared native stash anchor/);
  assert.deepEqual(events,['probe','stash-close']);

  const poses = data.clients.map((c) => c.state.players[0]);
  const plan = await planStashPairWorker({ ...data,poses,geometry: { clearShot: () => true } },deps);
  assert.equal(plan.reposition,true);
  assert.throws(() => checkpointStashPairPoses({ ...data,plan }),/after the private server has stopped/);
  checkpointStashPairPoses({ ...data,plan,serverStopped: true });
  const saved = new DatabaseSync(data.database);
  try {
    const world = openWorld(saved);
    for (const [i, client] of data.clients.entries()) {
      const { id,spawn } = world.character(client.id);
      assert.equal(id,client.welcome.characterId);
      assert.deepEqual(spawn,plan.poses[i]);
      client.welcome = { ...client.welcome,spawn };
      client.welcomes++;
      client.actor = spawn;
      client.state.players = [{ ...spawn,id: client.id }];
      writeFileSync(join(client.dir,'scene.txt'),randomUUID() + ' 1 0 0 0\nEND\n');
    }
  } finally { saved.close(); }
  const pair = await openStashPairWorker({ ...data,plan },deps);
  try { assert.deepEqual(pair.anchor,plan.anchor); }
  finally { await pair.close(); }
});

test('server-world fixture keeps its retired lot off player gear and exposes only authorized scene reads', async t => {
  const data = fixture(t);
  const {deps,events}=emulateWorker();
  let network;
  const db=new DatabaseSync(data.database);
  const policy=privateStashUsePolicy(['alpha','bravo'],()=>network);
  const sessions=data.clients.map(client=>({active:true,id:client.id,characterId:client.welcome.characterId,pose:client.actor}));
  const liveSession=index=>sessions[index];
  const worldPolicy={...policy,enabled:true,worldId:data.worldId,liveSession};
  const scene=createStashScene({...worldPolicy,stashes:policy.openAuthority(db,worldPolicy)});
  const dispatch=(index,stash)=>scene.dispatch(index,{type:'scene',stash},{type:'scene',down:false});
  let pair;
  try {
    assert.deepEqual((await dispatch(0,{action:'nearby',request:'none'})).stashes,[]);
    pair=await openStashPairWorker({...data,serverWorld:true},deps);
    network=pair.network;
    assert.equal(pair.fixtureDatabase,data.database);
    const seed=db.prepare(`SELECT p.player,i.owner,i.id,z.units FROM inventory_items i
      JOIN characters p ON p.character_id=i.owner JOIN inventory_consumption z ON z.item_id=i.id`).get();
    assert.match(seed.player,/^stash-fixture-/);
    assert.equal(seed.units,1);
    assert(!sessions.some(session=>session.characterId===seed.owner));
    assert.equal(events.filter(op=>op==='retire').length,1);
    assert.equal(events.filter(op=>op==='create').length,1);
    assert.equal((await dispatch(0,{request:'no-place',backpackId:seed.id,revision:0})).code,'STASH_BACKPACK_UNAVAILABLE');
    const {container}=pair.verified;
    const nearby=await dispatch(1,{action:'nearby',request:'nearby'});
    assert.deepEqual(nearby.stashes.map(row=>row.container),[container]);
    const open=await dispatch(1,{action:'view',request:'open',containerId:pair.stashId});
    assert.deepEqual(open.container,container);
    assert.deepEqual(open.items,[]);
    assert(!Object.hasOwn(open,'nativeId'));
    writeFileSync(join(data.clients[1].dir,'scene.txt'),randomUUID()+' 2 0 0 0\nEND\n');
    assert.deepEqual((await dispatch(0,{action:'nearby',request:'stale'})).stashes,[]);
  } finally {
    await scene.close();
    await pair?.close();
    db.close();
  }
});

test('reports no layout if the supplied static geometry blocks both approaches', async (t) => {
  const data = fixture(t);
  const { deps,events } = emulateWorker();
  await assert.rejects(planStashPairWorker({ ...data,geometry: { clearShot: () => false } },deps),
    /No shared native stash floor/);
  assert(events.includes('probe'));
  assert.equal(events.at(-1),'stash-close');
  assert(!events.includes('project'));
});
