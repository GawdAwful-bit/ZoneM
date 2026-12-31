import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createPopulation } from '../src/population.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { openStashWorker, openStashWorld, stageStashHost, stashTestCommand } from './stash-world.mjs';

const anchor = cordonSpawn(0);
const bravoSpawn = cordonSpawn(1);
const level = anchor.level;
const usage = 'Usage: node harness/native-stash.mjs GAME_DIRECTORY NEW_WORKER_DIRECTORY --live';
const fileDigest = /^[0-9a-f]{64}$/;
const saveStem = /^zonem_l01_escape_[0-9a-f]{32}$/;
const distance = (a, b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

function plan({ source, destination, live } = {}) {
  if (live !== true || typeof source !== 'string' || !source || typeof destination !== 'string' || !destination)
    throw Error(usage);
  const game = resolve(source), root = resolve(destination);
  const difference = relative(game,root);
  if (!difference || (!isAbsolute(difference) && difference !== '..' && !difference.startsWith('..' + sep)))
    throw Error('Choose a worker directory outside the source game');
  if (!lstatSync(game,{throwIfNoEntry:false})?.isDirectory()) throw Error('Missing source game directory');
  if (lstatSync(root,{throwIfNoEntry:false})) throw Error('Choose a new disposable worker directory');
  return {game,root};
}

function readOptional(path) {
  try { return readFileSync(path,'utf8'); }
  catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

async function waitForWorker(host, signal) {
  const population = createPopulation(level);
  const deadline = performance.now() + 90_000;
  let last;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    if (host.child.exitCode != null || host.child.signalCode != null)
      throw Error('Native stash worker exited before becoming ready');
    const failure = readOptional(join(host.dir,'worker-error.txt'));
    if (failure) throw Error('Native stash worker: ' + failure);
    const frame = readOptional(join(host.dir,'population-out.txt'));
    const now = performance.now();
    if (population.ingest(frame,now)) {
      const nearby = population.view(anchor,now).length;
      const seq = Number(frame.split('\n',1)[0]);
      if (nearby && last !== undefined && seq > last) return {seq,nearby};
      if (nearby) last = seq;
    }
    await sleep(100,undefined,{signal});
  }
  throw Error('Timed out waiting for two advancing native Cordon population frames');
}

function verifiedManifest(root) {
  const saves = join(root,'appdata','zonem_saves');
  const data = JSON.parse(readFileSync(join(saves,'zonem-' + level + '.json'),'utf8'));
  function record(value) {
    assert.equal(value?.version,1);
    assert.equal(value.level,level);
    assert.match(value.stem,saveStem);
    for (const [digest,extension] of [[value,'.scop'],[value.companion,'.scoc']]) {
      assert.ok(digest && fileDigest.test(digest.sha256) && Number.isSafeInteger(digest.size) && digest.size > 0,
        'Expected a fingerprinted native save and marshal sidecar');
      const file = statSync(join(saves,value.stem + extension));
      assert.ok(file.isFile());
      assert.equal(file.size,digest.size);
    }
    return value.stem;
  }
  return {stem:record(data),previous:data.previous === undefined ? undefined : record(data.previous)};
}

function openLocalStore(root) {
  const db = new DatabaseSync(join(root,'native-stash.sqlite'));
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    return {db,world:openWorld(db)};
  } catch (error) {
    db.close();
    throw error;
  }
}

function testSessions(world, expected) {
  const character = (id, spawn) => {
    const saved = world.character(id);
    if (expected) {
      assert.equal(saved.id,expected[id].characterId);
      assert.deepEqual(saved.spawn,spawn);
    }
    return {active:true,characterId:saved.id,pose:{...spawn,id}};
  };
  const alpha = character('alpha',anchor), bravo = character('bravo',bravoSpawn);
  const alphaHandle = Symbol('authenticated alpha'), bravoHandle = Symbol('authenticated bravo');
  const sessions = new Map([[alphaHandle,alpha],[bravoHandle,bravo]]);
  world.checkpoint(sessions.values());
  return {alpha,bravo,alphaHandle,bravoHandle,sessions};
}

function assertOneSpend(db, placement, alphaId, backpackId) {
  const stashes = db.prepare('SELECT * FROM test_native_stashes').all();
  assert.equal(stashes.length,1);
  assert.equal(stashes[0].id,placement.container.containerId);
  assert.equal(stashes[0].character_id,alphaId);
  assert.equal(stashes[0].backpack,backpackId);
  assert.equal(stashes[0].checkpoint,placement.checkpoint);
  const containers = db.prepare('SELECT container_id, revision FROM inventory_containers').all();
  assert.deepEqual(containers.map((row) => ({...row})),[{container_id:stashes[0].id,revision:0}]);
  const spent = db.prepare('SELECT item_id,units FROM inventory_consumption').all();
  assert.deepEqual(spent.map((row) => ({...row})),[{item_id:backpackId,units:1}]);
  const lots = db.prepare('SELECT id,owner,section,count FROM inventory_items').all();
  assert.deepEqual(lots.map((row) => ({...row})),[{id:backpackId,owner:alphaId,section:'itm_backpack',count:1}]);
}

export async function runNativeStash(options, {
  signal, progress = console.log, provision = provisionWorker, start = startWorker,
  ready = waitForWorker, stage = stageStashHost, openChannel = openStashWorker,
} = {}) {
  const {game,root} = plan(options);
  signal?.throwIfAborted();
  const report = {ok:false,root,checks:[],level};
  let cleanupOverlay, store, host, channel, provisioned = false, failure;
  const mark = (label) => {
    report.checks.push(label);
    progress('PASS ' + label);
  };
  const cleanup = async (fn) => {
    try { await fn(); }
    catch (error) {
      failure = failure ? new AggregateError([failure,error],failure.message + '; cleanup: ' + error.message) : error;
    }
  };
  async function boot() {
    signal?.throwIfAborted();
    host = await start(root,{level,persist:true});
    const population = await ready(host,signal);
    channel = openChannel(host,{level});
    return population;
  }
  async function stop() {
    if (channel) { await channel.close(); channel = undefined; }
    if (host) { await host.stop(); host = undefined; }
  }

  try {
    const provisionedRoot = provision(game,root);
    provisioned = true;
    assert.equal(realpathSync(provisionedRoot),realpathSync(root));
    cleanupOverlay = stage(root,{disposable:true});
    store = openLocalStore(root);
    const initial = testSessions(store.world);
    const backpackId = randomUUID();
    const inventory = openInventory(store.db,{isStockSection:(section) => section === 'itm_backpack'});
    inventory.grant(initial.alpha.characterId,backpackId,{section:'itm_backpack',count:1,ammo:0,condition:1});
    const request = {type:'stash-test-place',request:'native-stash-placement',backpackId,revision:0};
    const configure = (identities) => openStashWorld(store.db,{
      enabled:true,worldId:store.world.worldId,
      liveSession:(handle) => identities.sessions.get(handle),
      placement:() => anchor,
      // This fixture admits only the two verified Rookie Village floor positions.
      reachable:(live,target) => distance(target,anchor) <= 0.85 &&
        [anchor,bravoSpawn].some((spawn) => distance(live.pose,spawn) <= 0.05),
      canSpend:(live,id) => live.characterId === initial.alpha.characterId && id === backpackId,
      workerFor:(assigned) => assigned === level ? channel : undefined,
    });
    report.worldId = store.world.worldId;
    report.identities = {alpha:initial.alpha.characterId,bravo:initial.bravo.characterId};
    report.beforePopulation = await boot();
    mark('first native Cordon worker ready');

    const before = configure(initial);
    await assert.rejects(stashTestCommand(before,Symbol('unadmitted'),request),{code:'STASH_UNAUTHENTICATED'});
    await assert.rejects(stashTestCommand(before,initial.bravoHandle,request),{code:'STASH_BACKPACK_UNAVAILABLE'});
    initial.alpha.pose = {...initial.alpha.pose,x:anchor.x+6};
    await assert.rejects(stashTestCommand(before,initial.alphaHandle,request),{code:'STASH_OUT_OF_REACH'});
    assert.equal(inventory.depletion.hasConsumption(backpackId),false);
    initial.alpha.pose = {...anchor,id:'alpha'};
    mark('admission, ownership and placement reach reject without a spend');

    signal?.throwIfAborted();
    const placed = await stashTestCommand(before,initial.alphaHandle,request);
    report.placement = placed;
    assert.equal(placed.container.worldId,store.world.worldId);
    assert.equal(placed.container.level,level);
    assert.ok(Number.isSafeInteger(placed.nativeId));
    assert.ok(distance(placed.position,anchor) <= 0.85);
    assert.deepEqual(placed.items,[]);
    assertOneSpend(store.db,placed,initial.alpha.characterId,backpackId);
    report.liveSave = verifiedManifest(root);
    assert.equal(report.liveSave.stem,placed.checkpoint);
    assert.ok(report.liveSave.previous);
    mark('native stash placed, two live generations saved and one backpack spent');

    const list = {type:'stash-test-list',containerId:placed.container.containerId};
    const seen = await stashTestCommand(before,initial.bravoHandle,list);
    assert.deepEqual(seen,placed);
    initial.bravo.pose = {...bravoSpawn,id:'bravo',x:anchor.x+6};
    await assert.rejects(stashTestCommand(before,initial.bravoHandle,list),{code:'STASH_OUT_OF_REACH'});
    initial.bravo.pose = {...bravoSpawn,id:'bravo',level:'l02_garbage'};
    await assert.rejects(stashTestCommand(before,initial.bravoHandle,list),{code:'STASH_OUT_OF_REACH'});
    initial.bravo.pose = {...anchor,id:'bravo',z:anchor.z+1};
    await assert.rejects(stashTestCommand(before,initial.bravoHandle,list),{code:'STASH_OUT_OF_REACH'});
    initial.bravo.pose = {...bravoSpawn,id:'bravo'};
    mark('second identity sees empty stash only from the admitted map and fixture positions');

    const firstPid = host.child.pid;
    store.world.checkpoint(initial.sessions.values());
    await stop();
    report.restartSave = verifiedManifest(root);
    assert.notEqual(report.restartSave.stem,report.liveSave.stem);
    assert.equal(report.restartSave.previous,report.liveSave.stem);
    store.db.close();
    store = undefined;

    store = openLocalStore(root);
    assert.equal(store.world.worldId,report.worldId);
    const rejoined = testSessions(store.world,initial);
    report.afterPopulation = await boot();
    report.workerPids = [firstPid,host.child.pid];
    assert.equal(verifiedManifest(root).stem,report.restartSave.stem);
    const after = configure(rejoined);
    await assert.rejects(stashTestCommand(after,initial.bravoHandle,list),{code:'STASH_UNAUTHENTICATED'});
    const restored = await stashTestCommand(after,rejoined.bravoHandle,list);
    report.restored = restored;
    assert.deepEqual(restored.container,placed.container);
    assert.equal(restored.checkpoint,placed.checkpoint);
    assert.ok(distance(restored.position,placed.position) <= 0.05);
    assert.deepEqual(restored.items,[]);
    mark('cold worker and SQLite reopen restore the same stash UUID and native position');

    const replay = await stashTestCommand(after,rejoined.alphaHandle,request);
    assert.deepEqual(replay,restored);
    await assert.rejects(stashTestCommand(after,rejoined.alphaHandle,{...request,request:'another-placement'}),
      {code:'STASH_BACKPACK_UNAVAILABLE'});
    assertOneSpend(store.db,placed,rejoined.alpha.characterId,backpackId);
    assert.equal(verifiedManifest(root).stem,report.restartSave.stem);
    mark('placement replay after reconnect returns the restored stash without a second spend or save');
  } catch (error) {
    failure = error;
  } finally {
    if (channel) await cleanup(() => channel.close());
    if (host) await cleanup(() => host.stop());
    if (store) await cleanup(() => store.db.close());
    if (cleanupOverlay && (!host || host.child.exitCode != null || host.child.signalCode != null))
      await cleanup(cleanupOverlay);
    if (provisioned) {
      report.ok = !failure;
      if (failure) report.error = failure.message;
      await cleanup(() => writeFileSync(join(root,'native-stash-report.json'),JSON.stringify(report,null,2) + '\n',
        {flag:'wx'}));
    }
  }
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals} = parseArgs({
    options:{live:{type:'boolean',default:false}},
    allowPositionals:true,
  });
  if (positionals.length !== 2 || !values.live) throw Error(usage);
  const signal = new AbortController();
  const cancel = () => signal.abort(Error('Native stash test interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const [source,destination] = positionals;
    const report = await runNativeStash({source,destination,live:true},{signal:signal.signal});
    console.log(JSON.stringify(report,null,2));
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
