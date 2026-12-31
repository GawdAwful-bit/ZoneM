import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { createPopulation } from '../src/population.mjs';
import { cordonSpawn } from '../src/world.mjs';
import { openStashCustody } from './stash-custody.mjs';
import { openStashWorker, openStashWorld, stageStashHost, stashTestCommand } from './stash-world.mjs';

const anchor = cordonSpawn(0);
const level = anchor.level;
const stock = {section:'itm_backpack',count:1,ammo:0,condition:1};
const username = 'native-custody-control';
const requestId = 'control-placement';
const usage = 'Usage: node harness/custody-live.mjs GAME_DIRECTORY NEW_WORKER_DIRECTORY --live';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{32}$/;
const token = /^[A-Za-z0-9_-]{1,64}$/;
const nativeName = /^[A-Za-z0-9_.-]{1,96}$/;
const generatedStem = /^zonem_l01_escape_[a-f0-9]{32}$/;
const equal = (keys,a,b) => keys.every((key) => a[key] === b[key]);
const scopeKeys = ['worldId','characterId','generation','processEpoch','run','level'];
const bindingKeys = [...scopeKeys,'actorNativeId','bagNativeId','nativeName','backpackId','revision'];
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const entry = (path) => lstatSync(path,{throwIfNoEntry:false});

function plan({source,destination,live} = {}) {
  if (live !== true || typeof source !== 'string' || !source || typeof destination !== 'string' || !destination)
    throw Error(usage);
  const game = realpathSync(resolve(source));
  const root = resolve(destination);
  const rel = relative(game,root);
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)))
    throw Error('Worker destination must be outside the source');
  if (!entry(game)?.isDirectory() || entry(root)) throw Error('Expected a source game and a new disposable worker directory');
  return {game,root};
}

function readOptional(path) {
  try { return readFileSync(path,'utf8'); }
  catch (error) { if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error; }
}

function removeOwned(path,bytes) {
  if (entry(path)?.isFile() && readFileSync(path).equals(Buffer.from(bytes))) unlinkSync(path);
}

export function stageCustodyLive(root) {
  if (!entry(join(root,'.zonem-host'))?.isFile()) throw Error('Expected a newly provisioned disposable worker');
  const scripts = join(root,'gamedata','scripts');
  for (const dir of [join(root,'gamedata'),scripts]) {
    if (!entry(dir)) mkdirSync(dir);
    else if (!entry(dir).isDirectory()) throw Error('Unexpected game scripts path');
  }
  const files = [
    ['zonem_stash_custody.script',new URL('../dedicated/zonem_stash_custody.script',import.meta.url)],
    ['zonem_custody_live.script',new URL('./custody-live.script',import.meta.url)],
  ].map(([name,source]) => [join(scripts,name),readFileSync(source)]);
  const staged = [];
  function close() { for (const [target,bytes] of staged) removeOwned(target,bytes); }
  try {
    for (const [target,bytes] of files) {
      writeFileSync(target,bytes,{flag:'wx'});
      staged.push([target,bytes]);
    }
    return close;
  } catch (error) { close(); throw error; }
}

export function parseCustodyLiveReply(raw, {scope,nonce,op,lot,original}) {
  if (!raw?.endsWith('\nEND\n')) return;
  const [header, ...rows] = raw.slice(0,-5).split('\n');
  const [version,epoch,echo,status,...extra] = header.split(' ');
  if (epoch !== scope.processEpoch || echo !== nonce) return;
  assert.ok(raw.length <= 1024 && version === 'CUSTODY1' && !extra.length,'Invalid custody reply header');
  if (['pending','unresolved'].includes(status) && !rows.length) return {status};
  const kind = {project:'projected',observe:'retired',audit:'restored'}[op];
  assert.ok(kind && status === kind && rows.length === 1,'Unexpected custody response');
  const parts = rows[0].split(' ');
  const [key,worldId,characterId,level,generation,actor,bag,native,run,processEpoch,backpackId,rev] = parts;
  const binding = {worldId,characterId,level,generation,actorNativeId:Number(actor),bagNativeId:Number(bag),
    nativeName:native,run,processEpoch,backpackId,revision:Number(rev)};
  const validId = (s) => /^(0|[1-9][0-9]{0,4})$/.test(s) && Number(s) <= 65_534;
  assert.ok(parts.length === 12 && key === 'BIND' && validId(actor) && validId(bag) && actor !== bag
    && nativeName.test(native) && backpackId === lot.backpackId && rev === String(lot.revision)
    && equal(original ? bindingKeys : scopeKeys,binding,original ?? scope),'Invalid custody binding evidence');
  return {status,binding};
}

export function openCustodyLiveChannel(host, scope, signal) {
  assert.ok(hex.test(scope.worldId) && uuid.test(scope.characterId) && uuid.test(scope.generation)
    && uuid.test(scope.processEpoch) && token.test(scope.run) && scope.level === level);
  const flag = join(host.dir,'custody-live.flag');
  const commandPath = join(host.dir,'custody-live-command.txt');
  const output = join(host.dir,'custody-live-output.txt');
  const enabled = ['CUSTODY1',scope.worldId,scope.characterId,scope.generation,scope.processEpoch,scope.run,scope.level].join(' ') + '\n';
  if (entry(commandPath)) throw Error('Stale custody worker command');
  writeFileSync(flag,enabled,{flag:'wx'});
  let closed = false, busy = false;

  async function send(op, lot, operation, original) {
    signal?.throwIfAborted();
    assert.ok(!closed && !busy && readOptional(flag) === enabled,'Custody channel unavailable');
    assert.ok(uuid.test(lot.backpackId) && lot.revision === 0);
    if (op !== 'project') assert.ok(uuid.test(operation?.operationId) && token.test(operation?.request));
    const nonce = randomUUID().replaceAll('-','');
    const text = ['CUSTODY1',scope.processEpoch,nonce,op,lot.backpackId,lot.revision,operation?.operationId ?? '-',
      operation?.request ?? '-'].join(' ') + '\nEND\n';
    writeFileSync(commandPath,text,{flag:'wx'});
    busy = true;
    try {
      const deadline = performance.now() + 12_000;
      while (performance.now() < deadline) {
        signal?.throwIfAborted();
        if (host.child.exitCode != null || host.child.signalCode != null) throw Error('Custody worker exited');
        const reply = parseCustodyLiveReply(readOptional(output),{scope,nonce,op,lot,original});
        if (reply?.status === 'unresolved') throw Error('Worker could not verify custody operation ' + op);
        if (reply) return reply;
        await sleep(75,undefined,{signal});
      }
      throw Error('Timed out waiting for custody worker ' + op);
    } finally {
      busy = false;
      removeOwned(commandPath,text);
    }
  }

  return {
    scope,
    async project(lot) { return (await send('project',lot)).binding; },
    async retire(command) { return (await send('retire',command,command)).status; },
    async observe(command) {
      const reply = await send('observe',command,command,command);
      if (reply.status === 'retired') return {...reply.binding,status:'retired',operationId:command.operationId,request:command.request};
    },
    async audit(record) { return (await send('audit',record,record,record)).binding; },
    close() {
      assert.ok(!busy,'Custody command still in progress');
      closed = true;
      removeOwned(flag,enabled);
    },
  };
}

async function ready(host, signal) {
  const population = createPopulation(level);
  let previous;
  const deadline = performance.now() + 90_000;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    if (host.child.exitCode != null || host.child.signalCode != null) throw Error('Native worker stopped before readiness');
    const failure = readOptional(join(host.dir,'worker-error.txt'));
    if (failure) throw Error('Native worker: ' + failure);
    const frame = readOptional(join(host.dir,'population-out.txt'));
    const now = performance.now();
    if (population.ingest(frame,now) && population.view(anchor,now).length) {
      const seq = Number(frame.split('\n',1)[0]);
      if (previous !== undefined && seq > previous) return;
      previous = seq;
    }
    await sleep(100,undefined,{signal});
  }
  throw Error('Native worker did not publish two advancing Cordon frames');
}

function manifest(root) {
  const dir = join(root,'appdata','zonem_saves');
  const data = JSON.parse(readFileSync(join(dir,'zonem-' + level + '.json'),'utf8'));
  assert.ok(data.level === level && generatedStem.test(data.stem),'Invalid Cordon save manifest');
  for (const [digest,ext] of [[data,'.scop'],[data.companion,'.scoc']]) {
    assert.ok(digest && /^[a-f0-9]{64}$/.test(digest.sha256) && Number.isSafeInteger(digest.size) && digest.size > 0,
      'Missing validated native or marshal checkpoint');
    const file = statSync(join(dir,data.stem + ext));
    assert.ok(file.isFile() && file.size === digest.size);
  }
  return data;
}

export async function runCustodyLive(options,{
  signal,progress = console.log,provision = provisionWorker,start = startWorker,waitReady = ready,
  stage = stageCustodyLive,stageStash = stageStashHost,connect = openCustodyLiveChannel,connectStash = openStashWorker,
} = {}) {
  const {game,root} = plan(options);
  signal?.throwIfAborted();
  const dbPath = join(root,'custody-live.sqlite');
  const report = {ok:false,checks:[],stashCreateRequests:0};
  let host,channel,stashChannel,db,world,unstage,unstageStash,binding,approved,proof,authority,run,rootOwned,failure;
  const cleanup = async (fn) => {
    try { await fn(); }
    catch (error) { failure = failure ? new AggregateError([failure,error],failure.message + '; ' + error.message) : error; }
  };
  const mark = (msg) => { report.checks.push(msg); progress('PASS ' + msg); };
  function store() {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    world = openWorld(db);
  }
  async function boot(characterId) {
    signal?.throwIfAborted();
    host = await start(root,{level,persist:true});
    await waitReady(host,signal);
    const scope = {worldId:world.worldId,characterId,generation:randomUUID(),processEpoch:randomUUID(),run,level};
    channel = connect(host,scope,signal);
    const worker = connectStash(host,{level});
    stashChannel = {
      send(op, request) {
        if (op === 'create') report.stashCreateRequests++;
        return worker.send(op,request);
      },
      snapshot: () => worker.snapshot(),
      close: () => worker.close(),
    };
    report.workerPids ??= [];
    report.workerPids.push(host.child.pid);
  }
  async function stop() {
    if (channel) { await channel.close(); channel = undefined; }
    if (stashChannel) { await stashChannel.close(); stashChannel = undefined; }
    if (host) { await host.stop(); host = undefined; }
  }
  function coordinator() {
    const runtime = {
      retire(command) {
        assert.ok(authority.authorization(command),'SQLite authorization must precede native release');
        return channel.retire(command);
      },
      observe: (command) => channel.observe(command),
      async checkpoint() {
        const result = await host.snapshot();
        const saved = manifest(root);
        assert.equal(result.stem,saved.stem);
        (report.retirementCheckpoints ??= []).push(saved);
        return result;
      },
    };
    authority = openStashCustody(db,{
      enabled:true,worldId:world.worldId,timeout:15_000,
      nativeFor: (p) => channel && equal(scopeKeys,p,channel.scope) ? runtime : undefined,
      // The private fixture has one delivery path and never projects again.
      exclusive: (p) => !!proof && equal(bindingKeys,p,proof),
    });
  }

  try {
    const made = provision(game,root);
    rootOwned = true;
    assert.equal(realpathSync(made),realpathSync(root));
    unstage = stage(root);
    unstageStash = stageStash(root,{disposable:true});
    store();
    const characterId = world.character(username).id;
    const live = {active:true,characterId,pose:{...anchor,id:username}};
    const handle = {};
    const liveSession = (key) => key === handle && live;
    world.checkpoint([live]);
    run = randomUUID();
    const inventory = openInventory(db,{isStockSection:(section) => section === stock.section});
    const backpackId = randomUUID();
    inventory.grant(characterId,backpackId,stock);
    const gear = world.liveInventory(characterId,run);
    const deliveries = gear.next();
    assert.equal(deliveries.length,1);
    assert.deepEqual(deliveries[0],{id:backpackId,...stock});
    await boot(characterId);
    binding = await channel.project({backpackId,revision:0});
    assert.ok(binding && equal(scopeKeys,binding,channel.scope) && binding.backpackId === backpackId && binding.revision === 0);
    gear.acknowledge([backpackId]);
    assert.deepEqual(gear.next(),[]);
    report.binding = binding;
    proof = binding;
    coordinator();
    assert.equal(authority.registerProjection(binding),true);
    mark('one tracked backpack projected onto the native worker actor and acknowledged');

    const evidence = {worldId:binding.worldId,characterId,level,generation:binding.generation,
      actorNativeId:binding.actorNativeId,bagNativeId:binding.bagNativeId,nativeName:binding.nativeName,request:requestId};
    approved = await authority.resolveCustody(evidence,{signal});
    assert.ok(approved?.exclusive && authority.holds(backpackId) && authority.canSpend(live,backpackId));
    const retired = {...db.prepare('SELECT * FROM test_stash_native_custody').get()};
    assert.equal(retired.phase,'retired');
    assert.equal(retired.checkpoint,manifest(root).stem);
    assert.equal(report.retirementCheckpoints.length,2);
    assert.notEqual(report.retirementCheckpoints[0].stem,retired.checkpoint);
    assert.equal(inventory.depletion.hasConsumption(backpackId),false);
    report.retirement = retired;
    mark('native backpack absent from ALife, online objects and inventory before the spend');

    const request = {type:'stash-test-place',request:requestId,backpackId,revision:0};
    function openPlacement() {
      return openStashWorld(db,{enabled:true,worldId:world.worldId,liveSession,
        placement:() => anchor,reachable:(session,target) => distance(target,anchor) <= 0.85 && session === live,
        canSpend:authority.canSpend,workerFor:() => stashChannel});
    }
    async function place(stashes) {
      const {type,...input} = request;
      assert.ok(authority.permitRequest(live,input));
      return stashTestCommand(stashes,handle,request);
    }

    const placed = await place(openPlacement());
    assert.deepEqual(placed.items,[]);
    assert.equal(placed.container.worldId,world.worldId);
    assert.equal(placed.checkpoint,manifest(root).stem);
    report.placement = placed;
    mark('one native stash checkpointed using the retired backpack lot');

    await stop();
    report.restartStem = manifest(root).stem;
    db.close();
    db = undefined;
    proof = undefined;
    store();
    assert.equal(world.worldId,binding.worldId);
    assert.equal(world.character(username).id,characterId);
    await boot(characterId);
    assert.equal(manifest(root).stem,report.restartStem);
    assert.notEqual(channel.scope.processEpoch,binding.processEpoch);
    proof = await channel.audit(retired);
    assert.ok(proof && equal(bindingKeys,proof,binding),'Saved native retirement did not reload');
    coordinator();
    const stashes = openPlacement();
    const restored = await stashes.read(handle,placed.container.containerId);
    assert.deepEqual(restored.container,placed.container);
    assert.deepEqual(restored.items,[]);
    assert.ok(distance(placed.position,restored.position) <= 0.05);
    assert.deepEqual(await place(stashes),restored);
    assert.equal(manifest(root).stem,report.restartStem);
    assert.equal(report.stashCreateRequests,1);
    assert.deepEqual(db.prepare('SELECT item_id,units FROM inventory_consumption').all().map((r) => ({...r})),
      [{item_id:backpackId,units:1}]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM test_stash_native_custody').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_containers').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_items').get().n,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM test_native_stashes').get().n,1);
    assert.deepEqual(world.liveInventory(characterId,randomUUID()).next(),[]);
    report.restored = restored;
    mark('cold restart observes the retired backpack and same stash, with one total spend after replay');
  } catch (error) { failure = error; }
  finally {
    if (channel) await cleanup(() => channel.close());
    if (stashChannel) await cleanup(() => stashChannel.close());
    if (host) await cleanup(() => host.stop());
    if (db) await cleanup(() => db.close());
    if (!host || host.child.exitCode != null || host.child.signalCode != null) {
      if (unstageStash) await cleanup(unstageStash);
      if (unstage) await cleanup(unstage);
    }
    if (rootOwned) {
      report.ok = !failure;
      if (failure) report.error = failure.message;
      await cleanup(() => writeFileSync(join(root,'custody-live-report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'}));
    }
  }
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{live:{type:'boolean'}}});
  if (!values.live || positionals.length !== 2) throw Error(usage);
  const signal = new AbortController();
  const abort = () => signal.abort(Error('Native custody control interrupted'));
  process.on('SIGINT',abort);
  process.on('SIGTERM',abort);
  try {
    const [source,destination] = positionals;
    const result = await runCustodyLive({source,destination,live:true},{signal:signal.signal});
    console.log(JSON.stringify(result,null,2));
  } finally {
    process.off('SIGINT',abort);
    process.off('SIGTERM',abort);
  }
}
