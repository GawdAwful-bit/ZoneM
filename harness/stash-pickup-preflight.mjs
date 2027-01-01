import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { validPosition } from '../src/world.mjs';
import { openStashPickupWorker, stageStashPickupWorker } from './stash-pickup-worker.mjs';
import { openStashWorker, stageStashHost } from './stash-world.mjs';

const level = 'l01_escape';
const privateRoot = fileURLToPath(new URL('../.local/',import.meta.url));
const reportName = 'stash-place-native-report.json';
const manifestName = `zonem-${level}.json`;
const usage = 'Usage: node harness/stash-pickup-preflight.mjs --live PLACEMENT_RUN MATCHING_STOPPED_GAME NEW_RUN_DIRECTORY';
const entry = path=>lstatSync(path,{throwIfNoEntry:false});
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const stem = /^zonem_l01_escape_[a-f0-9]{32}$/;
const sha = /^[a-f0-9]{64}$/;
const nonce = ()=>randomUUID().replaceAll('-','');
const distance = (a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const same = (keys,a,b)=>!!a && !!b && keys.every(key=>a[key]===b[key]);
const contains = (base,path)=>{
  const rel=relative(base,path);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
};

function privateDirectory(path) {
  assert(contains(privateRoot,path) && entry(path)?.isDirectory() && realpathSync(path)===path,
    'Expected a physical directory under .local');
  return path;
}

export function planStashPickupPreflight({live,placement,game,destination}={}) {
  if (live!==true || !placement || !game || !destination) throw Error(usage);
  const run = privateDirectory(resolve(placement));
  const stock = privateDirectory(resolve(game));
  const proposed = resolve(destination);
  const root = join(privateDirectory(dirname(proposed)),basename(proposed));
  assert(!entry(root) && !contains(run,root) && !contains(stock,root) && !contains(run,stock) && !contains(stock,run),
    'Use a fresh run folder and a separate matching stopped Game');
  const source = privateDirectory(join(run,'worker'));
  assert(entry(join(source,'.zonem-host'))?.isFile() && !entry(join(source,'.zonem-host.lock')) &&
    !entry(join(stock,'.zonem-host.lock')),'Close the source worker and matching Game before preflight');
  return {run,stock,source,root};
}

function boundedFile(path,cap,{unique=true}={}) {
  const stat = entry(path);
  assert(stat?.isFile() && (!unique || stat.nlink===1) && stat.size>0 && stat.size<=cap,`Expected a bounded regular file: ${basename(path)}`);
  return stat.size;
}

function small(path,cap) {
  const size = boundedFile(path,cap);
  const bytes = readFileSync(path);
  assert.equal(bytes.length,size,'Preflight evidence changed while reading');
  return bytes;
}

async function fingerprint(path,cap,{unique=true,signal}={}) {
  const size = boundedFile(path,cap,{unique});
  const hash = createHash('sha256');
  let observed=0;
  for await (const bytes of createReadStream(path,{end:size,signal})) {
    hash.update(bytes);
    observed+=bytes.length;
  }
  assert.equal(observed,size,'Preflight input changed while hashing');
  return {size,sha256:hash.digest('hex')};
}

export { fingerprint as fingerprintPickupArtifact };

function generation(saved,needsMarshal) {
  const valid = part=>Number.isSafeInteger(part?.size) && part.size>0 && part.size<=512*1024*1024 &&
    typeof part.sha256==='string' && sha.test(part.sha256);
  assert(saved?.version===1 && saved.level===level && typeof saved.stem==='string' && stem.test(saved.stem) && valid(saved) &&
    (valid(saved.companion) || (!needsMarshal && saved.companion===null)),'Expected a committed Cordon save and Marshal generation');
  return saved;
}

export function parseStashPickupPlacement(report) {
  const {creation,reopened,result,workerSaves} = report ?? {};
  const ref = result?.container;
  assert(report?.ok===true && report.creates===1 && report.releases===1 && result?.ok===true && result.type==='stash-result' &&
    typeof result.request==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(result.request) && /^[a-f0-9]{32}$/.test(ref?.worldId) && ref.level===level &&
    uuid.test(ref.containerId) && ref.revision===0 && Array.isArray(workerSaves) && workerSaves.length===2 && workerSaves.every(value=>stem.test(value)) &&
    workerSaves[0]!==workerSaves[1] && creation?.stage==='create' && reopened?.stage==='inspect' && creation.itemCount===0 &&
    reopened.itemCount===0 && creation.containerId===ref.containerId && reopened.containerId===ref.containerId &&
    Number.isSafeInteger(creation.nativeId) && creation.nativeId>=0 && creation.nativeId<=65534 && reopened.nativeId===creation.nativeId &&
    same(['level','x','y','z','levelVertex','gameVertex'],creation.position,reopened.position) &&
    same(['level','x','y','z'],creation.position,result.position) && creation.position.level===level && validPosition(creation.position) &&
    Number.isSafeInteger(creation.position.levelVertex) && creation.position.levelVertex>=0 && creation.position.levelVertex<=4294967294 &&
    Number.isSafeInteger(creation.position.gameVertex) && creation.position.gameVertex>=0 && creation.position.gameVertex<=65534,
  'The placement report does not prove one checkpointed, empty, reopened player stash');
  return {container:{...ref},position:{...creation.position},nativeId:creation.nativeId,request:result.request,placementStem:workerSaves[1]};
}

export function verifyStashPickupPlacementLedger(db,proof) {
  const {worldId,containerId,revision} = proof.container;
  assert.equal(db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value,worldId);
  const row = db.prepare(`SELECT s.id,s.level,s.x,s.y,s.z,s.request,s.checkpoint,s.backpack_revision,
    i.id AS backpack,i.owner,s.character_id,i.section,i.count,i.ammo,i.revision AS item_revision,d.units,c.revision
    FROM test_native_stashes s JOIN inventory_containers c ON c.world_id=? AND c.level=s.level AND c.container_id=s.id
    JOIN inventory_items i ON i.id=s.backpack JOIN inventory_consumption d ON d.item_id=i.id WHERE s.id=?`).get(worldId,containerId);
  assert(row?.request===proof.request && row.checkpoint===proof.placementStem && row.revision===revision &&
    same(['level','x','y','z'],row,proof.position) && uuid.test(row.backpack) && row.owner===row.character_id &&
    row.section==='itm_backpack' && row.count===1 && row.ammo===0 && row.units===1 && row.item_revision===row.backpack_revision,
  'The copied world does not contain the original confirmed backpack spend and stash position');
  const contents = db.prepare(`SELECT 1 FROM inventory_items WHERE drop_level=? AND
    CASE WHEN json_valid(location) THEN json_extract(location,'$.containerId') END=? LIMIT 1`).get(level,containerId);
  assert(!contents,'The copied placement ledger is no longer empty');
  return {backpackId:row.backpack,unitSpent:row.units,placementStem:row.checkpoint};
}

export async function copyStashPickupCheckpoint(source,destination,{signal}={}) {
  assert(realpathSync(source)===source && realpathSync(destination)===destination && !contains(source,destination) &&
    !contains(destination,source) && !entry(join(source,'.zonem-host.lock')) && !entry(join(destination,'appdata')),
    'Copy only a stopped worker checkpoint into a fresh physical worker');
  const saves = join(source,'appdata','zonem_saves');
  assert(entry(join(source,'appdata'))?.isDirectory() && entry(saves)?.isDirectory() && realpathSync(saves)===saves,
    'Expected a physical worker save directory');
  const path = join(saves,manifestName), manifest = small(path,8192);
  const saved = generation(JSON.parse(manifest),true);
  const previous = saved.previous===undefined ? undefined : generation(saved.previous,false);
  assert(previous?.stem!==saved.stem,'Save manifest repeats its current generation');
  const output = join(destination,'appdata','zonem_saves');
  const files = [];
  for (const item of [saved,previous].filter(Boolean)) {
    const pairs = [[item.stem+'.scop',item],...(item.companion ? [[item.stem+'.scoc',item.companion]] : [])];
    for (const [name,digest] of pairs) {
      const cap = 512*1024*1024;
      assert.equal(boundedFile(join(saves,name),cap),digest.size,'Committed generation size mismatch');
      files.push({name,size:digest.size,sha256:digest.sha256,cap});
    }
  }
  mkdirSync(join(destination,'appdata'),{mode:0o700});
  mkdirSync(output,{mode:0o700});
  for (const {name,cap,...digest} of files) {
    signal?.throwIfAborted();
    const target=join(output,name);
    copyFileSync(join(saves,name),target,constants.COPYFILE_EXCL);
    assert.deepEqual(await fingerprint(target,cap,{signal}),digest,'Copied native or Marshal checksum mismatch');
  }
  function stableManifest() {
    assert(!entry(join(source,'.zonem-host.lock')) && small(path,8192).equals(manifest),'Source worker checkpoint changed');
  }
  stableManifest();
  writeFileSync(join(output,manifestName),manifest,{flag:'wx'});
  return {stem:saved.stem,previous:previous?.stem??null,async verifySource(){
    stableManifest();
    for (const {name,cap,...digest} of files) assert.deepEqual(await fingerprint(join(saves,name),cap),digest,'Source worker save changed');
    stableManifest();
  }};
}

function optional(path,cap) {
  try {
    const stat=entry(path);
    if (stat?.isFile() && stat.size<=cap) return readFileSync(path,'utf8');
  }
  catch (error) { if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error; }
}

function removeOwned(path,text) { if (optional(path,8192)===text) unlinkSync(path); }

function stageActor(root) {
  const scripts = join(root,'gamedata','scripts');
  assert(entry(scripts)?.isDirectory() && realpathSync(scripts)===scripts);
  const path = join(scripts,'zonem_stash_pickup_preflight.script');
  const text = readFileSync(new URL('./stash-pickup-preflight.script',import.meta.url),'utf8');
  writeFileSync(path,text,{flag:'wx'});
  return () => removeOwned(path,text);
}

export function parseStashPickupActorReply(raw,{boot,lease,request,position}) {
  if (typeof raw!=='string' || raw.length>512 || !raw.endsWith('\nEND\n')) return;
  const [head,...rows] = raw.slice(0,-5).split('\n');
  const [version,e,l,n,status,...extra] = head.split(' ');
  if (e!==boot || l!==lease || n!==request) return;
  assert(version==='PREFLIGHT1' && !extra.length,'Malformed actor preflight receipt');
  if (['unverified','invalid_floor','not_near'].includes(status) && rows.length===0) return {status};
  const [kind,...fields] = rows[0]?.split(' ') ?? [];
  assert(['positioned','nearby'].includes(status) && rows.length===1 && kind==='ACTOR' && fields.length===8 &&
    fields.slice(0,6).every(value=>/^-?\d+(?:\.\d+)?$/.test(value)) && fields.slice(6).every(value=>value==='0' || value==='1'),
  'Malformed actor preflight evidence');
  const [x,y,z,ax,ay,az] = fields.slice(0,6).map(Number);
  const before = {level,x,y,z}, after = {level,x:ax,y:ay,z:az};
  assert(validPosition(before) && validPosition(after) && distance(after,position)<=3.000001 &&
    (status==='positioned' ? distance(before,position)>2.999999 : distance(before,position)<=3.000001),
  'Native worker actor did not reach the verified stash');
  return {status,before,after,initiallyOnline:fields[6]==='1',onlineAtArrival:fields[7]==='1'};
}

async function until(get,label,timeout,signal) {
  const deadline = performance.now()+timeout;
  while (performance.now()<deadline) {
    signal?.throwIfAborted();
    const value = await get();
    if (value) return value;
    await sleep(150,undefined,{signal});
  }
  throw Error('Timed out waiting for '+label);
}

function healthy(host) {
  assert(host.child.exitCode==null && host.child.signalCode==null,'Private pickup worker exited');
  const failure = optional(join(host.dir,'worker-error.txt'),2048);
  if (failure) throw Error('Private pickup worker: '+failure.trim());
}

async function positionActor(host,proof,signal,{move=true}={}) {
  const dir = host.dir, epochFile = join(dir,'worker-epoch.txt');
  const boot = /^(\d{29})\n$/.exec(optional(epochFile,32))?.[1];
  assert(boot,'Expected the current worker boot epoch');
  const lease = nonce(), request = nonce();
  const flag = join(dir,'stash-pickup-preflight-flag'), input = join(dir,'stash-pickup-preflight-request.txt');
  const enabled = `PREFLIGHT1 ${boot} ${lease}\n`;
  const {containerId} = proof.container, {nativeId,position} = proof;
  const coords = [position.x,position.y,position.z].map(n=>n.toFixed(7));
  const body = ['PREFLIGHT1',boot,lease,request,move?'approach':'observe',containerId,nativeId,...coords].join(' ')+'\nEND\n';
  writeFileSync(flag,enabled,{flag:'wx'});
  try {
    writeFileSync(input,body,{flag:'wx'});
    return await until(()=>{
      healthy(host);
      assert(optional(epochFile,32)===boot+'\n','Private worker boot changed while positioning');
      return parseStashPickupActorReply(optional(join(dir,'stash-pickup-preflight-output.txt'),512),{boot,lease,request,position});
    },'actor position at the verified stash',10000,signal);
  } finally {
    removeOwned(input,body);
    removeOwned(flag,enabled);
  }
}

export async function runStashPickupPreflight(options,{
  signal,progress=()=>{},provision=provisionWorker,start=startWorker,stageHost=stageStashHost,stagePickup=stageStashPickupWorker,
  stagePosition=stageActor,connectHost=openStashWorker,connectPickup=openStashPickupWorker,position=positionActor,
}={}) {
  const {run,stock,source,root} = planStashPickupPreflight(options);
  signal?.throwIfAborted();
  const reportPath = join(run,reportName), worldPath = join(run,'world.sqlite');
  const placementBytes = small(reportPath,16384);
  const proof = parseStashPickupPlacement(JSON.parse(placementBytes));
  const closedLedger = ()=>assert(!['-wal','-shm','-journal'].some(suffix=>entry(worldPath+suffix)),'Use the closed standalone placement world database');
  closedLedger();
  const ledgerDigest = await fingerprint(worldPath,32*1024*1024,{signal});
  const executable = join('bin','AnomalyDX11.exe');
  assert.deepEqual(await fingerprint(join(source,executable),128*1024*1024,{unique:false,signal}),
    await fingerprint(join(stock,executable),128*1024*1024,{unique:false,signal}),'Choose the same engine build as the checkpoint worker');

  mkdirSync(root,{mode:0o700});
  const report={ok:false,source:run,worker:join(root,'worker'),placement:proof,checks:[]};
  let host,reader,pickup,copied, failure;
  const overlays = [], cleanupErrors=[];
  const mark = message=>{report.checks.push(message);progress(message);};
  async function cleanup(action) { try { await action(); } catch (error) { cleanupErrors.push(error); } }
  try {
    const worldCopy=join(root,'placement-world.sqlite');
    copyFileSync(worldPath,worldCopy,constants.COPYFILE_EXCL);
    assert.deepEqual(await fingerprint(worldCopy,32*1024*1024,{signal}),ledgerDigest);
    closedLedger();
    const db=new DatabaseSync(worldCopy,{readOnly:true});
    try { report.debit=verifyStashPickupPlacementLedger(db,proof); }
    finally { db.close(); }
    mark('Placement report matches the empty container and one-unit spend in the copied SQLite ledger');

    assert.equal(provision(stock,report.worker),report.worker);
    for (const stage of [stageHost,stagePickup,stagePosition]) overlays.push(stage(report.worker,{disposable:true}));
    copied = await copyStashPickupCheckpoint(source,report.worker,{signal});
    report.generation={stem:copied.stem,previous:copied.previous};
    host = await start(report.worker,{level,persist:true,recoverReceipts({checkpoint}) {
      return checkpoint?.stem===copied.stem && checkpoint.marshaled===true;
    }});
    const population=createPopulation(level);
    let seen=false;
    await until(()=>{
      healthy(host);
      if (!population.ingest(optional(join(host.dir,'population-out.txt'),2*1024*1024),performance.now())) return;
      if (seen) return true;
      seen=true;
    },'advancing native population in the copied checkpoint',90000,signal);
    const command={worldId:proof.container.worldId,level,containerId:proof.container.containerId,position:proof.position};
    reader=connectHost(host,{level});
    const registered=await reader.send('inspect',command);
    assert(registered?.status==='ready' && registered.nativeId===proof.nativeId && registered.items?.length===0 &&
      same(['level','x','y','z','levelVertex','gameVertex'],registered.position,proof.position),
      'Copied checkpoint does not contain the exact empty tagged ALife stash');
    report.alife=registered;
    mark('Read the same tagged empty ALife entity from the copied checkpoint');

    report.actor=await position(host,proof,signal);
    assert(['nearby','positioned'].includes(report.actor.status) && distance(report.actor.after,proof.position)<=3.000001,
      'Could not verify the private worker actor at the stash');
    pickup=connectPickup(host,{disposable:true,worldId:command.worldId,level,timeout:3000});
    report.online=await until(async()=>{
      const reply=await pickup.inspect({...command,nativeId:proof.nativeId},{signal});
      if (reply.status==='offline') return;
      assert.equal(reply.status,'empty',`Worker could not verify the unchanged empty native stash (${reply.status})`);
      assert(reply.nativeId===proof.nativeId && reply.containerId===command.containerId && reply.worldId===command.worldId &&
        same(['level','x','y','z','levelVertex','gameVertex'],reply.position,registered.position) &&
        reply.liveBox?.nativeId===proof.nativeId && reply.liveBox.section==='inv_backpack' && reply.liveBox.empty===true,
      'Online evidence does not match the copied placement and ALife read');
      return reply;
    },'the same empty inv_backpack to stream online',15000,signal);
    report.actorAfter=await position(host,proof,signal,{move:false});
    assert(report.actorAfter.status==='nearby' && distance(report.actorAfter.after,proof.position)<=3.000001 &&
      report.actorAfter.onlineAtArrival===true,'The worker actor or online stash moved away after readback');
    mark('Verified the same online stock box and empty ALife and online inventories');
  } catch (error) { failure=error; report.failure=error.message; }
  finally {
    await cleanup(()=>pickup?.close());
    await cleanup(()=>reader?.close());
    const beforeStop=cleanupErrors.length;
    await cleanup(()=>host?.stop());
    if (cleanupErrors.length===beforeStop) for (const unstage of overlays.reverse()) await cleanup(unstage);
    await cleanup(async()=>{
      await copied?.verifySource();
      closedLedger();
      assert(small(reportPath,16384).equals(placementBytes),'Source placement evidence changed');
      assert.deepEqual(await fingerprint(worldPath,32*1024*1024),ledgerDigest,'Source placement ledger changed');
      report.sourceReadbackVerified=!!copied;
    });
    report.ok=!failure && cleanupErrors.length===0;
    if (cleanupErrors.length) report.cleanupErrors=cleanupErrors.map(error=>error.message);
    writeFileSync(join(root,'stash-pickup-preflight.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  }
  if (cleanupErrors.length) throw new AggregateError([...(failure?[failure]:[]),...cleanupErrors],'Pickup preflight or cleanup failed');
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals} = parseArgs({options:{live:{type:'boolean'}},allowPositionals:true});
  if (!values.live || positionals.length!==3) throw Error(usage);
  const [placement,game,destination]=positionals;
  const control=new AbortController();
  const cancel=()=>control.abort(Error('Pickup preflight interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const report=await runStashPickupPreflight({live:true,placement,game,destination},{signal:control.signal,progress:console.log});
    console.log('Evidence saved under '+dirname(report.worker));
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
