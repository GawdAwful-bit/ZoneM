import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openInventory } from '../src/inventory.mjs';
import { openWorld } from '../src/persistence.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST, validPosition } from '../src/world.mjs';
import { openCustodyLiveChannel, stageCustodyLive } from './custody-live.mjs';
import { openStashPlacementBridge } from './stash-placement.mjs';
import { openStashPlayerPlacement } from './stash-player-placement.mjs';
import { openStashWorker, stageStashHost } from './stash-world.mjs';

const level = 'l01_escape';
const account = 'native-placement';
const host = '127.0.0.1';
const backpack = {section:'itm_backpack',count:1,ammo:0,condition:1};
const usage = 'Usage: node harness/stash-place-native.mjs CLEAN_GAME_DIRECTORY NEW_RUN_DIRECTORY --live';
const entry = path => lstatSync(path,{throwIfNoEntry:false});
const nonce = () => randomUUID().replaceAll('-','');
const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

export function planNativeStashPlacement({source,destination,live} = {}) {
  if (live !== true || !source || !destination) throw Error(usage);
  const game = realpathSync(resolve(source));
  const target = resolve(destination);
  const root = join(realpathSync(dirname(target)), relative(dirname(target),target));
  const fromGame = relative(game,root);
  assert(isAbsolute(fromGame) || fromGame === '..' || fromGame.startsWith('..'+sep), 'The run must be outside the source game');
  assert(entry(game)?.isDirectory() && !entry(root), 'Use a clean source game and a new run directory');
  return {game,root};
}

export function parseNativeStashOwner(raw, {challenge,generation,request}) {
  if (typeof raw !== 'string' || raw.length > 4096 || !raw.endsWith('\nEND\n')) return;
  const [header,...rows] = raw.slice(0,-5).split('\n');
  const [version,seen,key,map,x,y,z,count,matched,pressed,placed,...extra] = header.split(' ');
  if (seen !== challenge || key !== generation) return;
  const position = {level:map,x:Number(x),y:Number(y),z:Number(z)};
  assert(version === 'PLACE1' && map === level && [x,y,z].every(value => number.test(value)) && validPosition(position) &&
    /^\d{1,3}$/.test(count) && /^[01]$/.test(matched) && /^[01]$/.test(pressed) && /^[01]$/.test(placed) && !extra.length && rows.length <= 1,
  'Invalid native owner evidence');
  const row = rows[0];
  if (row) {
    const [kind,echo] = row.split(' ');
    assert(echo === request && ['stash-intent','stash-payload','stash-ack'].includes(kind), 'Unexpected native stash frame');
  }
  return {position,count:Number(count),matched:matched === '1',pressed:pressed === '1',placed:Number(placed),row};
}

function optional(path) {
  try { return readFileSync(path,'utf8'); }
  catch (error) { if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error; }
}

function stageOwner(root) {
  assert(entry(join(root,'.zonem-host'))?.isFile());
  const scripts = join(root,'gamedata','scripts');
  const files = [
    ['zonem_stash.script',new URL('../client/gamedata/scripts/zonem_stash.script',import.meta.url)],
    ['zonem_stash_place_native.script',new URL('./stash-place-native.script',import.meta.url)],
  ];
  const staged = [];
  const cleanup = () => {
    for (const [file,bytes] of staged) if (entry(file)?.isFile() && readFileSync(file).equals(bytes)) unlinkSync(file);
  };
  try {
    for (const [name,url] of files) {
      const file = join(scripts,name), bytes = readFileSync(url);
      writeFileSync(file,bytes,{flag:'wx'});
      staged.push([file,bytes]);
    }
    return cleanup;
  } catch (error) { cleanup(); throw error; }
}

async function until(get, label, {signal,timeout = 15000} = {}) {
  const deadline = performance.now()+timeout;
  while (performance.now()<deadline) {
    signal?.throwIfAborted();
    const result = await get();
    if (result) return result;
    await sleep(80,undefined,{signal});
  }
  throw Error('Timed out waiting for '+label);
}

function alive(worker) {
  if (worker.child.exitCode != null || worker.child.signalCode != null) throw Error('Native stash process exited');
  const failure = optional(join(worker.dir,'worker-error.txt'));
  if (failure) throw Error('Native stash process: ' + failure.slice(0,400));
}

function ownerMailbox(worker,request,signal) {
  const prefix = join(worker.dir,'stash-place-native-');
  const flag = prefix+'test.flag', input = prefix+'input.txt';
  writeFileSync(flag,request+'\n',{flag:'wx'});
  return {
    async exchange(generation,{rows=[],binding,press=false,timeout}={}) {
      signal?.throwIfAborted();
      const challenge = nonce();
      const content = [
        `PLACE1 ${challenge} ${generation} ${binding?.bagNativeId ?? 65535} ${binding?.nativeName ?? '-'} ${press ? 1 : 0}`,
        generation+' 0 0 0 0',...rows,'END','',
      ].join('\n');
      writeFileSync(input,content,{flag:'wx'});
      try {
        return await until(() => {
          alive(worker);
          return parseNativeStashOwner(optional(prefix+'output.txt'),{challenge,generation,request});
        },'native owning actor frame',{signal,timeout});
      } finally { if (optional(input) === content) unlinkSync(input); }
    },
    close() { if (optional(flag) === request+'\n') unlinkSync(flag); },
  };
}

async function joinPrivate(server,token,pose,signal) {
  const socket = net.connect({host,port:server.port});
  const frames = [];
  let failure;
  socket.on('error',error => {failure = error;});
  const closed = new Promise(resolve => socket.once('close',resolve));
  createInterface({input:socket,crlfDelay:Infinity}).on('line',line => {
    try { frames.push(JSON.parse(line)); }
    catch (error) { failure = error; }
    if (frames.length > 512) frames.shift();
  });
  const send = message => socket.write(JSON.stringify(message)+'\n');
  const frame = (type,match=()=>true) => until(() => {
    if (failure) throw failure;
    if (socket.destroyed) throw Error('Private stash session closed');
    return frames.find(row=>row.type===type && match(row));
  },type,{signal});
  send({type:'join',v:1,id:account,token,build:PLAYTEST,...pose});
  try {
    const welcome = await frame('welcome');
    return {welcome,frame,send,close:async()=>{socket.destroy();await closed;}};
  } catch (error) { socket.destroy(); await closed; throw error; }
}

export async function runNativeStashPlacement(options,{signal,progress=console.log} = {}) {
  const {game,root} = planNativeStashPlacement(options);
  signal?.throwIfAborted();
  mkdirSync(root);
  const dbPath = join(root,'world.sqlite'), journalPath = join(root,'bridge.sqlite');
  const request = nonce(), token = randomBytes(32).toString('hex'), backpackId = randomUUID();
  const ownerRoot = join(root,'owner'), workerRoot = join(root,'worker');
  const report = {checks:[],ownerSaves:[],workerSaves:[],creates:0,releases:0};
  const mark = check => {report.checks.push(check); progress('PASS ' + check);};
  let db, server, bridge, peer, source, target, ui, custody, rawWorker, admission, endpoint, controller;
  let stageUi, stageCustody, stageWorker, soleProjection = false, bridgeError, failure, restoreWorker = false;
  const cleanup = async fn => {
    try { await fn(); }
    catch (error) { failure = failure ? new AggregateError([failure,error], failure.message + '; ' + error.message) : error; }
  };
  async function targetBoot() {
    target = await startWorker(workerRoot,{level,persist:true});
    rawWorker = openStashWorker(target,{level});
    const raw = rawWorker, worker = target;
    const restored = restoreWorker;
    endpoint = {pid:worker.child.pid,channel:{
      async send(operation,command) {
        if (operation === 'create') report.creates++;
        const reply = await raw.send(operation,command);
        if (reply.status === 'ready' && (operation === 'create' || restored)) {
          report[operation === 'create' ? 'creation' : 'reopened'] = {
            stage:operation,containerId:command.containerId,nativeId:reply.nativeId,position:reply.position,itemCount:reply.items.length,
          };
        }
        return reply;
      },
      async snapshot() {
        const {stem} = await worker.snapshot();
        report.workerSaves.push(stem);
        return {stem};
      },
    }};
    await until(() => {
      alive(worker);
      return optional(join(worker.dir,'population-out.txt'))?.endsWith('\nEND\n');
    },'placement worker population',{signal,timeout:90000});
  }

  try {
    provisionWorker(game,ownerRoot);
    provisionWorker(game,workerRoot);
    stageCustody = stageCustodyLive(ownerRoot);
    stageUi = stageOwner(ownerRoot);
    stageWorker = stageStashHost(workerRoot,{disposable:true});
    source = await startWorker(ownerRoot,{level,persist:true});
    ui = ownerMailbox(source,request,signal);
    const first = await ui.exchange(randomUUID(),{timeout:90000});
    await targetBoot();

    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    const world = openWorld(db);
    const characterId = world.character(account).id;
    const inventory = openInventory(db,{isStockSection:section=>section==='itm_backpack'});
    const pose = {...first.position,id:account};
    world.checkpoint([{characterId,pose}]);
    const targetFloor = await rawWorker.send('probe',{worldId:world.worldId,containerId:randomUUID(),position:pose});
    assert(targetFloor.status === 'anchor' && distance(pose,targetFloor.position) <= 0.85,'No worker floor at the owning actor');
    function privateController() {
      return openStashPlayerPlacement(db,{disposable:true,worldId:world.worldId,playerIds:[account],timeout:45000,
        admissionFor:()=>admission,exclusive:()=>soleProjection,workerFor:map=>map===level ? endpoint : undefined,
        placement:live=>live.pose,reachable:(live,point)=>distance(live.pose,point)<=1.25});
    }
    async function admit(processEpoch,run) {
      controller = privateController();
      server = await startServer({host,port:0,accounts:{[account]:token},dbPath,playtest:true,stashPlacement:controller.stashPlacement});
      peer = await joinPrivate(server,token,pose,signal);
      assert.equal(peer.welcome.worldId,world.worldId);
      assert.equal(peer.welcome.characterId,characterId);
      assert(peer.welcome.spawn?.level === level && distance(peer.welcome.spawn,pose) <= 0.55,
        'Server did not admit the verified owning actor pose');
      admission = {active:true,worldId:world.worldId,characterId,level,generation:randomUUID(),processEpoch,run};
      bridge = openStashPlacementBridge({disposable:true,journalPath,...controller.bridgeHooks(account),onError:error=>{bridgeError=error;}});
      bridge.stash.session({worldId:world.worldId,characterId,level,generation:admission.generation});
    }
    const run = randomUUID(), processEpoch = randomUUID();
    await admit(processEpoch,run);
    inventory.grant(characterId,backpackId,backpack);
    const gear = world.liveInventory(characterId,run);
    assert.deepEqual(gear.next(),[{id:backpackId,...backpack}]);
    custody = openCustodyLiveChannel(source,admission,signal);
    const binding = await custody.project({backpackId,revision:0});
    const sourceOwner = {pid:source.child.pid,scope:admission,
      retire:command=>{report.releases++;return custody.retire(command);},observe:custody.observe,
      async checkpoint() {
        const {stem} = await source.snapshot();
        report.ownerSaves.push(stem);
        return {stem};
      },
    };
    const before = await ui.exchange(admission.generation,{binding,rows:bridge.stash.rows()});
    assert(before.matched && before.count === first.count+1 && !before.pressed && before.placed === 0,'Exact stock backpack must be in the source actor inventory');
    gear.acknowledge([backpackId]);
    assert.deepEqual(gear.next(),[]);
    assert.deepEqual({...db.prepare('SELECT character_id,run FROM projected_items WHERE item_id=?').get(backpackId)},
      {character_id:characterId,run});
    soleProjection = true;
    assert(controller.registerProjection(account,sourceOwner,binding),'Failed to bind the acknowledged native backpack');
    mark('authenticated actor owns one exact native stock backpack and acknowledged its lot');

    let sequence = 0;
    async function exchange(press=false) {
      if (bridgeError) throw bridgeError;
      const nonce = admission.generation;
      const frame = await ui.exchange(nonce,{binding,press,rows:bridge.stash.rows()});
      assert(distance(frame.position,pose)<=0.55,'Owning actor moved away from its accepted position');
      const scene = {type:'scene',seq:++sequence,inventory:{weapon:'wpn_pm',hp:1,loaded:8,reserve:0},actions:[]};
      if (frame.row) bridge.stash.attach(`header\n${frame.row}\nEND\n`,scene,performance.now(),true);
      return {frame,scene};
    }
    const shown = await exchange(true);
    assert(shown.frame.pressed && shown.frame.matched && shown.frame.row ===
      `stash-intent ${request} ${binding.actorNativeId} ${binding.bagNativeId} ${binding.nativeName}`,'Stock named dialog did not submit the bound bag');
    const firstSend = await until(async()=>{
      const candidate = await exchange();
      if (candidate.scene.stash) return candidate;
    },'retired backpack and native placement payload',{signal,timeout:90000});
    assert.deepEqual(firstSend.scene.stash,{request,backpackId,revision:0});
    assert(!firstSend.frame.matched && firstSend.frame.count === first.count && firstSend.frame.placed === 0);
    assert.equal(report.releases,1);
    assert.equal(new Set(report.ownerSaves).size,2);
    assert.equal(inventory.depletion.hasConsumption(backpackId),false);
    mark('stock named dialog selected the real bag and its owning game checkpointed exact retirement');

    const resultFor = () => peer.frame('stash-result',row=>row.request===request);
    peer.send(firstSend.scene);
    const result = await resultFor();
    assert.equal(result.ok,true,result.code);
    assert.equal(report.creates,1);
    assert.equal(new Set(report.workerSaves).size,2);
    assert.equal(report.creation?.containerId,result.container.containerId);
    assert.equal(report.creation?.itemCount,0);
    mark('a separate game persisted one stock stash after the authoritative exact spend');

    // Keep the native receipt undelivered until a new admission and a cold
    // worker read. The local journal still owns the original request ID.
    await peer.close(); peer = undefined;
    admission = undefined;
    await bridge.close(); bridge = undefined;
    await server.close(); server = undefined;
    await rawWorker.close(); rawWorker = undefined;
    await target.stop(); target = undefined;
    soleProjection = false;
    restoreWorker = true;
    await targetBoot();
    await admit(processEpoch,run);
    sequence = 0;
    assert(bridge.stash.rows().includes(`stash-resume ${request} ${backpackId} 0`));
    const resend = await exchange();
    assert.deepEqual(resend.scene.stash,firstSend.scene.stash);
    peer.send(resend.scene);
    const replay = await resultFor();
    assert.deepEqual(replay,result);
    assert.equal(report.reopened?.containerId,result.container.containerId);
    assert.equal(report.reopened?.itemCount,0);
    assert(bridge.stash.receive(replay),'Bridge did not record the replayed server receipt');
    const acknowledged = await exchange();
    assert.equal(acknowledged.frame.row,`stash-ack ${request}`);
    assert.equal(acknowledged.frame.placed,1);
    assert.equal(acknowledged.frame.count,first.count);
    assert(!acknowledged.frame.matched);
    assert.deepEqual(bridge.stash.rows().filter(row=>!row.startsWith('stash-session ')),[]);
    assert.equal(report.creates,1);
    assert.equal(report.releases,1);
    const spend = db.prepare('SELECT item_id, units FROM inventory_consumption').all();
    assert.deepEqual(spend.map(row=>({...row})),[{item_id:backpackId,units:1}]);
    const stashes = db.prepare('SELECT id, backpack, character_id, checkpoint FROM test_native_stashes').all();
    assert.deepEqual(stashes.map(row=>({...row})),[{id:result.container.containerId,backpack:backpackId,
      character_id:characterId,checkpoint:report.workerSaves.at(-1)}]);
    assert.deepEqual(world.liveInventory(characterId,randomUUID()).next(),[]);
    report.result = result;
    mark('fresh admission read the same cold-restored stash and the owning game acknowledged it once');
  } catch (error) { failure = error; }
  finally {
    await cleanup(()=>peer?.close());
    await cleanup(()=>bridge?.close());
    await cleanup(()=>server?.close());
    await cleanup(()=>custody?.close());
    await cleanup(()=>ui?.close());
    await cleanup(()=>rawWorker?.close());
    await cleanup(()=>target?.stop());
    await cleanup(()=>source?.stop());
    await cleanup(()=>stageWorker?.());
    await cleanup(()=>stageUi?.());
    await cleanup(()=>stageCustody?.());
    await cleanup(()=>db?.close());
  }
  if (failure) throw failure;
  writeFileSync(join(root,'stash-place-native-report.json'),JSON.stringify({ok:true,...report},null,2)+'\n',{flag:'wx'});
  return report;
}

if (import.meta.main) {
  const [source,destination,flag,...extra] = process.argv.slice(2);
  const control = new AbortController();
  process.once('SIGINT',()=>control.abort());
  try { await runNativeStashPlacement({source,destination,live:flag==='--live' && !extra.length},{signal:control.signal}); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
