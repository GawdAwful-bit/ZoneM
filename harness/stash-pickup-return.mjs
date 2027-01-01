import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker,startWorker } from '../dedicated/worker.mjs';
import { createPopulation } from '../src/population.mjs';
import { copyStashPickupCheckpoint,fingerprintPickupArtifact,parseStashPickupPlacement,verifyStashPickupPlacementLedger } from './stash-pickup-preflight.mjs';
import { openStashPickupWorker,stageStashPickupWorker } from './stash-pickup-worker.mjs';

const privateRoot=fileURLToPath(new URL('../.local/',import.meta.url));
const level='l01_escape', section='itm_backpack', version='STASHRETURN1';
const prefix='stash-pickup-return-';
const usage='Usage: node harness/stash-pickup-return.mjs --live PREFLIGHT_RUN MATCHING_STOPPED_GAME NEW_RUN_DIRECTORY';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const bootPattern=/^\d{29}$/;
const stem=/^zonem_l01_escape_[a-f0-9]{32}$/;
const uint=/^(?:0|[1-9]\d{0,4})$/;
const safeName=/^[A-Za-z0-9_.-]{1,96}$/;
const entry=path=>lstatSync(path,{throwIfNoEntry:false});
const token=()=>randomUUID().replaceAll('-','');
const same=(keys,a,b)=>!!a && !!b && keys.every(key=>a[key]===b[key]);
const coords=['level','x','y','z','levelVertex','gameVertex'];
const contains=(base,path)=>{
  const part=relative(base,path);
  return !isAbsolute(part) && part!=='..' && !part.startsWith('..'+sep);
};

function directory(path) {
  assert(contains(privateRoot,path) && entry(path)?.isDirectory() && realpathSync(path)===path,'Expected a physical private directory under .local');
  return path;
}

function read(path,limit) {
  try {
    const stat=entry(path);
    if (!stat) return;
    assert(stat.isFile() && stat.nlink===1 && stat.size<=limit,'Unexpected private stock return file');
    const text=readFileSync(path,'utf8');
    if (Buffer.byteLength(text)<=limit) return text;
  } catch (error) { if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error; }
}

function removeOwned(path,text) {
  // The script is larger than a mailbox message. Bound the read by the
  // exact bytes staged, then verify contents before removing anything.
  if(read(path,Buffer.byteLength(text))===text) unlinkSync(path);
}

export function planStashPickupReturn({live,preflight,game,destination}={}) {
  if (live!==true || !preflight || !game || !destination) throw Error(usage);
  const run=directory(resolve(preflight)), stock=directory(resolve(game)), target=resolve(destination);
  directory(dirname(target));
  const source=directory(join(run,'worker'));
  assert(!entry(target) && !contains(run,target) && !contains(stock,target) && !contains(run,stock) && !contains(stock,run),
    'Use a fresh output directory and separate matching Game');
  assert(!entry(join(source,'.zonem-host.lock')) && !entry(join(stock,'.zonem-host.lock')),'Use only stopped source games');
  return {run,source,stock,target};
}

export function verifyStashPickupReturnInput(preflight,placement) {
  const proof=parseStashPickupPlacement(placement);
  const {container,nativeId,position}=proof;
  assert(preflight?.ok===true && preflight.sourceReadbackVerified===true && preflight.debit?.unitSpent===1 &&
    uuid.test(preflight.debit.backpackId) && preflight.debit.placementStem===proof.placementStem &&
    same(['worldId','level','containerId','revision'],container,preflight.placement?.container) && preflight.placement.nativeId===nativeId &&
    preflight.alife?.status==='ready' && preflight.alife.nativeId===nativeId && preflight.alife.items?.length===0 &&
    same(coords,position,preflight.alife.position) && preflight.online?.status==='empty' && preflight.online.nativeId===nativeId &&
    preflight.online.containerId===container.containerId && preflight.online.worldId===container.worldId &&
    same(coords,position,preflight.online.position) && typeof preflight.online.name==='string' && safeName.test(preflight.online.name) &&
    preflight.online.liveBox?.nativeId===nativeId && preflight.online.liveBox.section==='inv_backpack' &&
    preflight.online.liveBox.empty===true && preflight.actorAfter?.onlineAtArrival===true,
  'Expected a completed empty-box preflight for the exact paid placement');
  return {...proof,name:preflight.online.name,backpackId:preflight.debit.backpackId};
}

export function parseStashReturnReply(raw,expected) {
  if (typeof raw!=='string' || raw.length>768 || !raw.endsWith('\nEND\n')) return;
  const [header,...rows]=raw.slice(0,-5).split('\n');
  const [protocol,boot,lease,challenge,operation,status,...extra]=header.split(' ');
  if (!same(['boot','lease','challenge'],{boot,lease,challenge},expected)) return;
  assert(protocol===version && operation===expected.operation && !extra.length,'Mismatched stock return receipt');
  if (status==='unverified' && rows.length===0) return {status};
  const [kind,actor,box,id,name,stock,before,after,origin,...rest]=rows[0]?.split(' ')??[];
  assert(['verified','replayed'].includes(status) && rows.length===1 && kind==='RETURNED' && !rest.length &&
    [actor,box,id,before,after].every(value=>uint.test(value) && Number(value)<=65534) && Number(box)===expected.nativeId &&
    id!==box && id!==actor && box!==actor && safeName.test(name) && stock===section && Number(after)===Number(before)+1 &&
    Number(before)<=64 && bootPattern.test(origin),'Invalid stock return inventory proof');
  return {status,actor:Number(actor),box:Number(box),id:Number(id),name,section:stock,before:Number(before),after:Number(after),origin};
}

export function stageReturn(root) {
  const scripts=directory(join(root,'gamedata','scripts'));
  const file=join(scripts,'zonem_stash_pickup_return.script');
  const content=readFileSync(new URL('./stash-pickup-return.script',import.meta.url),'utf8');
  writeFileSync(file,content,{flag:'wx'});
  return ()=>removeOwned(file,content);
}

async function waitFor(poll,label,timeout,signal) {
  const deadline=performance.now()+timeout;
  while (performance.now()<deadline) {
    signal?.throwIfAborted();
    const value=await poll();
    if (value) return value;
    await pause(100,undefined,{signal});
  }
  throw Error('Timed out waiting for '+label);
}

function alive(host) {
  assert(host.child.exitCode==null && host.child.signalCode==null,'Private return worker exited');
  const failure=read(join(host.dir,'worker-error.txt'),2048);
  if (failure) throw Error(failure.trim());
}

export function openStashReturnChannel(host,{disposable,target,proof,operation,signal}={}) {
  assert(disposable===true && uuid.test(operation) && /^[a-f0-9]{32}$/.test(proof?.container?.worldId) &&
    uuid.test(proof.container.containerId) && proof.container.level===level && Number.isSafeInteger(proof.nativeId) &&
    proof.nativeId>=0 && proof.nativeId<=65534 && typeof proof.name==='string' && safeName.test(proof.name) &&
    directory(host.dir)===join(target,'appdata','zonem'),
    'Stock return is restricted to the new private worker');
  const bootFile=join(host.dir,'worker-epoch.txt'), levelFile=join(host.dir,'worker-level.txt');
  const boot=read(bootFile,32)?.trim(), lease=token();
  assert(bootPattern.test(boot) && read(levelFile,80)===level+'\n','No matching native return worker boot');
  const [flag,input,output]=['flag','request.txt','output.txt'].map(name=>join(host.dir,prefix+name));
  assert(!entry(input),'Unresolved private native return command');
  const {worldId,containerId}=proof.container;
  const armed=[version,boot,lease,worldId,containerId,proof.nativeId,proof.name,section,operation].join(' ')+'\n';
  writeFileSync(flag,armed,{flag:'wx'});
  let busy=false, closed=false, dispatched=false;
  return {boot,
    async send(action) {
      assert(!busy && !closed && ['execute','audit'].includes(action) && (action==='audit' || !dispatched),'Native return command unavailable');
      signal?.throwIfAborted();
      alive(host);
      assert(read(bootFile,32)===boot+'\n' && read(flag,384)===armed,'Private native return boot changed');
      const challenge=token(), body=[version,boot,lease,challenge,action,operation].join(' ')+'\nEND\n';
      if (action==='execute') dispatched=true;
      writeFileSync(input,body,{flag:'wx',flush:true});
      busy=true;
      try {
        return await waitFor(()=>{
          alive(host);
          assert(read(bootFile,32)===boot+'\n' && read(flag,384)===armed,'Private native return boot changed');
          return parseStashReturnReply(read(output,768),{boot,lease,challenge,operation,nativeId:proof.nativeId});
        },'stock return '+action,12000,signal);
      } finally {busy=false; removeOwned(input,body);}
    },
    close() {assert(!busy,'Native return command still in flight');closed=true;removeOwned(flag,armed);},
  };
}

export async function runStashPickupReturn(options,{
  signal,progress=()=>{},provision=provisionWorker,start=startWorker,connect=openStashReturnChannel,
  stage=stageReturn,stageRead=stageStashPickupWorker,openRead=openStashPickupWorker,
}={}) {
  const {run,source,stock,target}=planStashPickupReturn(options);
  signal?.throwIfAborted();
  const input=join(run,'stash-pickup-preflight.json'), before=read(input,32768);
  const preflight=JSON.parse(before);
  assert(preflight.worker===source,'Preflight report belongs to another worker');
  const original=directory(resolve(preflight.source));
  assert(!contains(original,target) && !contains(original,stock) && !contains(stock,original),
    'Keep the original placement separate from the trial and game source');
  const placementPath=join(original,'stash-place-native-report.json'), placement=read(placementPath,16384);
  const proof=verifyStashPickupReturnInput(preflight,JSON.parse(placement));
  const world=join(original,'world.sqlite');
  const standalone=()=>assert(!['-wal','-shm','-journal'].some(suffix=>entry(world+suffix)),'Use the standalone original placement ledger');
  standalone();
  const worldDigest=await fingerprintPickupArtifact(world,32*1024*1024,{signal});
  const exe=join('bin','AnomalyDX11.exe');
  assert.deepEqual(await fingerprintPickupArtifact(join(source,exe),128*1024*1024,{unique:false,signal}),
    await fingerprintPickupArtifact(join(stock,exe),128*1024*1024,{unique:false,signal}),'Worker engine differs from the stopped Game');
  const report={ok:false,checks:[],operation:randomUUID(),source:run,proof};
  const worker=join(target,'worker'), overlays=[], errors=[];
  mkdirSync(target,{mode:0o700});
  let sourceCopy,host,reader,channel,failure;
  const mark=label=>{report.checks.push(label);progress(label);};
  const cleanup=async fn=>{try {await fn();} catch(error){errors.push(error);}};

  async function boot(expected) {
    host=await start(worker,{level,persist:true,recoverReceipts:({checkpoint})=>checkpoint?.stem===expected && checkpoint.marshaled===true});
    const population=createPopulation(level);
    let seen=false;
    await waitFor(()=>{
      alive(host);
      if (!population.ingest(read(join(host.dir,'population-out.txt'),2*1024*1024),performance.now())) return;
      if (seen) return true;
      seen=true;
    },'two advancing native frames',90000,signal);
  }

  try {
    const copy=join(target,'placement-world.sqlite');
    copyFileSync(world,copy,constants.COPYFILE_EXCL);
    assert.deepEqual(await fingerprintPickupArtifact(copy,32*1024*1024,{signal}),worldDigest);
    standalone();
    const db=new DatabaseSync(copy,{readOnly:true});
    try {assert.equal(verifyStashPickupPlacementLedger(db,proof).backpackId,proof.backpackId);}
    finally {db.close();}
    assert.equal(provision(stock,worker),worker);
    overlays.push(stageRead(worker,{disposable:true}));
    overlays.push(stage(worker));
    sourceCopy=await copyStashPickupCheckpoint(source,worker,{signal});
    report.sourceStem=sourceCopy.stem;
    await boot(sourceCopy.stem);
    const {worldId,containerId}=proof.container;
    reader=openRead(host,{disposable:true,worldId,level});
    const empty=await reader.inspect({worldId,level,containerId,nativeId:proof.nativeId,position:proof.position},{signal});
    assert(empty.status==='empty' && empty.nativeId===proof.nativeId && empty.name===proof.name && same(coords,empty.position,proof.position),
      'Cold worker did not restore the exact empty online preflight box');
    await reader.close(); reader=undefined;
    mark('Fresh native read verified the exact preflight box and both empty inventories');

    writeFileSync(join(target,'return-authorization.json'),JSON.stringify({operation:report.operation,worldId,containerId,
      boxNativeId:proof.nativeId,backpackDebit:proof.backpackId,section},null,2)+'\n',{flag:'wx',flush:true});
    const channelOptions={disposable:true,target:worker,proof,operation:report.operation,signal};
    channel=connect(host,channelOptions);
    const first=await channel.send('execute');
    assert(first.status==='verified' && first.origin===channel.boot,'Stock return did not settle in its admitted native boot');
    report.returned=first;
    const {stem:save1}=await host.snapshot(), {stem:save2}=await host.snapshot();
    assert(stem.test(save1) && stem.test(save2) && save1!==save2 && save1!==sourceCopy.stem && save2!==sourceCopy.stem,
      'Stock return did not produce two new native checkpoints');
    report.returnCheckpoints=[save1,save2];
    assert.deepEqual(await channel.send('audit'),first);
    mark('Stock cleanup retired the box and one returned backpack remained in the actor inventory through two checkpoints');
    await channel.close(); channel=undefined;
    await host.stop(); host=undefined;
    const saved=JSON.parse(read(join(worker,'appdata','zonem_saves',`zonem-${level}.json`),8192));
    assert(stem.test(saved.stem) && saved.stem!==save2 && saved.previous?.stem===save2 && saved.companion,
      'Expected a clean shutdown checkpoint descended from the verified return');
    report.coldStem=saved.stem;
    await boot(saved.stem);
    channel=connect(host,channelOptions);
    assert.notEqual(channel.boot,first.origin);
    assert.deepEqual(await channel.send('audit'),first);
    report.replay=await channel.send('execute');
    assert.deepEqual(report.replay,{...first,status:'replayed'});
    assert.deepEqual(await channel.send('audit'),first);
    mark('Cold restore preserved the same returned native backpack and replay added nothing');
  } catch(error) {failure=error;report.failure=error.message;}
  finally {
    await cleanup(()=>channel?.close());
    await cleanup(()=>reader?.close());
    const beforeStop=errors.length;
    await cleanup(()=>host?.stop());
    if (errors.length===beforeStop) for (const unstage of overlays.reverse()) await cleanup(unstage);
    await cleanup(async()=>{
      await sourceCopy?.verifySource();
      standalone();
      assert(read(input,32768)===before && read(placementPath,16384)===placement,'Source evidence changed');
      assert.deepEqual(await fingerprintPickupArtifact(world,32*1024*1024),worldDigest,'Source ledger changed');
      report.sourceVerified=!!sourceCopy;
    });
    report.ok=!failure && !errors.length;
    if (errors.length) report.cleanupErrors=errors.map(error=>error.message);
    writeFileSync(join(target,'stash-pickup-return.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  }
  if (errors.length) throw new AggregateError([...(failure?[failure]:[]),...errors],'Stock return trial or cleanup failed');
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals}=parseArgs({options:{live:{type:'boolean'}},allowPositionals:true});
  if (!values.live || positionals.length!==3) throw Error(usage);
  const [preflight,game,destination]=positionals;
  const control=new AbortController();
  const stop=()=>control.abort(Error('Stock return trial interrupted'));
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  try {await runStashPickupReturn({preflight,game,destination,live:true},{signal:control.signal,progress:console.log});}
  finally {process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
