import assert from 'node:assert/strict';
import { fork,spawn } from 'node:child_process';
import { createHash,randomBytes } from 'node:crypto';
import { closeSync,copyFileSync,createReadStream,lstatSync,mkdirSync,openSync,
  realpathSync,statfsSync,writeFileSync } from 'node:fs';
import { dirname,isAbsolute,join,relative,resolve,sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker } from '../dedicated/worker.mjs';
import { marker as directWarpMarker } from '../native/worker-direct-warp.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as fogMarker } from '../native/worker-renderer-fog.mjs';
import { marker as geometryMarker } from '../native/worker-renderer-fast-geometry.mjs';
import { marker as loadDrawMarker } from '../native/worker-load-draw.mjs';
import { marker as offscreenMarker } from '../native/worker-offscreen.mjs';
import { marker as precacheMarker } from '../native/worker-precache.mjs';
import { marker as softwareMarker } from '../native/worker-software.mjs';
import { marker as detailGraphicsMarker } from './worker-detail-graphics-patch.mjs';
import { compareWorkerDetailGraphics,readWorkerDetailGraphics } from './worker-detail-graphics.mjs';
import { compareWorkerDirectWarp,readWorkerDirectWarp } from './worker-direct-warp.mjs';
import { compareFastGeometry } from './worker-fast-geometry.mjs';
import { compareWorkerLoadDraw,readWorkerLoadDraw } from './worker-load-draw.mjs';
import { analyzeWorkerOffscreen } from './worker-offscreen.mjs';
import { analyzeWorkerPrecache } from './worker-precache.mjs';

const local = fileURLToPath(new URL('../.local/',import.meta.url));
const temp = join(local,'temp98');
const engineExe = 'AnomalyDX11.exe';
const baselineBuild = { id:'53139429043',sha256:'2FA2B347E2F55B1B5D6B8F3219B357400C3D41B29F51181497B0EEF1BEA915C9' };
const loadDrawBuild = { id:'53154018543',sha256:'1ED0F03403BB745FDAE57081C6392935A4DEAA967516A70BB2410527344A4E4C' };
// Use only the verified executable hash from run 53158535610 at dd5935b.
const detailGraphicsBuild = { id:'53158535610',sha256:'0E5B08532104F1DCF0C8B866B8117C1486A4A2FC0C02DBC627C02ADAA43D4AEE' };
// Use only the verified executable hash from the experimental worker build at 444484e.
const directWarpBuild = { id:'444484e',sha256:'8838572A4BEA2877A014EE3F8BC4EEA73BDED6E9C8E7267EEF8A794513F19632' };
const samplerPath = fileURLToPath(new URL('./worker-footprint-sample.ps1',import.meta.url));
const nativeSave = fileURLToPath(new URL('./native-save.mjs',import.meta.url));
const adapter = new URL('./worker-footprint-worker.mjs',import.meta.url).href;
const helper = fileURLToPath(new URL('../dedicated/WorkerWindow.exe',import.meta.url));
const GiB=1024n**3n;
const reserve = { system:8n*GiB,temp:GiB,output:2n*GiB };
const entry = (path)=>lstatSync(path,{throwIfNoEntry:false});
const reportNames=['fresh','restore'];
const maxSamples = 1000;
const evidenceTags = [fogMarker,geometryMarker,offscreenMarker,precacheMarker,softwareMarker,loadDrawMarker,detailGraphicsMarker,directWarpMarker,
  '[x-ray]: Starting Main Loop','ZoneM worker: steady-state scene drawing and presentation disabled'];

function workerEnvironment(extra={}) {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/^(?:ZONEM_|ZM_FOOTPRINT_|TEMP$|TMP$)/i.test(key))),...extra,TEMP:temp,TMP:temp };
}

export function workerFootprintProfiles(fogBypass=false,{ loadingDraw=false,detailGraphics=false,directWarp=false }={}) {
  if ([fogBypass,loadingDraw,detailGraphics,directWarp].filter(Boolean).length>1)
    throw Error('Choose one of --loading-draw, --detail-graphics, --direct-warp or --fog-bypass for their respective pinned builds');
  const base={
    ZONEM_WORKER_SOFTWARE:'1',ZONEM_WORKER_OFFSCREEN:'1',ZONEM_WORKER_PRECACHE:'1',
    ZONEM_WORKER_DX11_PROBE:'1',ZONEM_WORKER_NO_FAST_GEOMETRY:'0',ZONEM_WORKER_SMALL_SURFACE:'0',
    ZONEM_WORKER_NO_FOG_VOLUMES:'0',ZONEM_SHOW_WORKER:'0',
  };
  if (loadingDraw) {
    return [
      { name:'warp-load-control',env:{...base,ZONEM_WORKER_LOAD_DRAW:'0'} },
      { name:'warp-load-skip',env:{...base,ZONEM_WORKER_LOAD_DRAW:'1'} },
    ];
  }
  if (detailGraphics) {
    return [
      { name:'warp-detail-control',env:{...base,ZONEM_WORKER_NO_DETAILS:'0'} },
      { name:'warp-detail-skip',env:{...base,ZONEM_WORKER_NO_DETAILS:'1'} },
    ];
  }
  if (directWarp) {
    return [
      { name:'warp-driver-control',env:{...base,ZONEM_WORKER_DIRECT_WARP:'0'} },
      { name:'warp-driver-direct',env:{...base,ZONEM_WORKER_DIRECT_WARP:'1'} },
    ];
  }
  return [
    { name:'warp',env:{...base} },
    { name:'warp-mesh',env:{...base,ZONEM_WORKER_NO_FAST_GEOMETRY:'1'} },
    { name:'warp-mesh-640',env:{...base,ZONEM_WORKER_NO_FAST_GEOMETRY:'1',ZONEM_WORKER_SMALL_SURFACE:'1'} },
    ...(fogBypass ? [{ name:'warp-fog',env:{...base,ZONEM_WORKER_NO_FOG_VOLUMES:'1'} }] : []),
  ];
}

export function workerFootprintPlan({ fogBypass=false,loadingDraw=false,detailGraphics=false,directWarp=false }={}) {
  const selected=directWarp ? directWarpBuild : loadingDraw ? loadDrawBuild : detailGraphics ? detailGraphicsBuild : baselineBuild;
  return { ...selected,profiles:workerFootprintProfiles(fogBypass,{loadingDraw,detailGraphics,directWarp}) };
}

export function measureFootprintStorage(paths,stat=statfsSync) {
  const values={};
  for (const [name,threshold] of Object.entries(reserve)) {
    if (!paths[name]) throw Error('Cannot verify '+name+' free space');
    const { bsize,bavail }=stat(paths[name],{bigint:true});
    const free = bsize*bavail;
    if (bsize<=0n || bavail<0n || free>BigInt(Number.MAX_SAFE_INTEGER))
      throw Error('Invalid '+name+' free-space result');
    values[name]=Number(free);
    if (free<=threshold)
      return { values,stop:name+'-reserve' };
  }
  return { values };
}

function inside(root,path) {
  const part=relative(root,path);
  return part && part!=='..' && !part.startsWith('..'+sep) && !isAbsolute(part);
}

function checkPath(path) {
  if (!inside(local,path) || !entry(resolve(local))?.isDirectory())
    throw Error('Use physical paths under the workspace .local directory');
  let parent=resolve(local);
  for (const name of relative(parent,path).split(sep)) {
    parent=join(parent,name);
    if (entry(parent)?.isSymbolicLink()) throw Error('Unexpected link in a private footprint path');
  }
}

async function sha256(path) {
  const hash=createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex').toUpperCase();
}

async function readLog(root,name) {
  const file=join(root,name+'.log');
  const stat=entry(file);
  if (!stat?.isFile() || stat.size<1 || stat.size>32*1024*1024) throw Error('Expected a bounded closed '+name+' engine log');
  const source=createReadStream(file,{encoding:'latin1',end:stat.size-1,highWaterMark:16*1024});
  const lines=createInterface({input:source,crlfDelay:Infinity});
  const evidence=[];
  let bytes=0;
  try {
    for await (const line of lines) {
      if (!evidenceTags.some((tag)=>line.includes(tag))) continue;
      bytes+=line.length+1;
      if (bytes>2*1024*1024) throw Error('Unexpected volume of engine comparison markers');
      evidence.push(line);
    }
  } finally {
    lines.close();
    source.destroy();
  }
  const end=entry(file);
  if (end?.size!==stat.size || end.mtimeMs!==stat.mtimeMs || end.ino!==stat.ino)
    throw Error('Engine log changed after the worker closed');
  return evidence.join('\n');
}

export function verifyFootprintLog(text,profile,pid) {
  const offscreen=analyzeWorkerOffscreen(text);
  const precache=analyzeWorkerPrecache(text);
  assert(offscreen.ready && offscreen.smallSurface===(profile.env.ZONEM_WORKER_SMALL_SURFACE==='1'),
    'Missing closed offscreen readiness or wrong target profile');
  if (offscreen.smallSurface)
    assert(offscreen.targets.every(({width,height})=>width===640 && height===360),'Expected the entire compact target sequence at 640 by 360');
  assert(precache.mode==='bypass' && precache.steadyReached &&
    precache.plans.some(({cpu,remaining})=>cpu>0 && remaining===0),'Reduced precache did not complete a bypass plan');
  const fog=text.split(/\r?\n/).filter(line=>line.includes(fogMarker+' ')).map(line=>{
    const match=new RegExp(fogMarker+' '+enginePin+' (control|disabled) configured=([01])\\s*$').exec(line);
    assert(match,'Invalid worker fog marker');
    return { mode:match[1],configured:match[2]==='1' };
  });
  const mode=profile.env.ZONEM_WORKER_NO_FOG_VOLUMES==='1' ? 'disabled' : 'control';
  assert(fog.length && fog.every(row=>row.mode===mode && row.configured===fog[0].configured),
    'Missing or changed configured fog evidence');
  const loadDraw=profile.env.ZONEM_WORKER_LOAD_DRAW;
  const loadingDraw=loadDraw===undefined ? undefined : readWorkerLoadDraw(text,loadDraw==='1' ? 'skip' : 'control');
  if (loadingDraw) assert.equal(loadingDraw.pid,pid,'Loading draw markers must match the owned native boot');
  const noDetails=profile.env.ZONEM_WORKER_NO_DETAILS;
  const detailGraphics=noDetails===undefined ? undefined : readWorkerDetailGraphics(text,noDetails==='1' ? 'skip' : 'control');
  if (detailGraphics) assert.equal(detailGraphics.pid,pid,'Detail graphics markers must match the owned native boot');
  const driverMode=profile.env.ZONEM_WORKER_DIRECT_WARP;
  const directWarp=driverMode===undefined ? undefined : readWorkerDirectWarp(text,driverMode==='1' ? 'direct' : 'control');
  if (directWarp) assert.equal(directWarp.pid,pid,'Direct WARP markers must match the owned native boot');
  return { featureLevel:offscreen.featureLevel,smallSurface:offscreen.smallSurface,targets:offscreen.targets,
    reducedDeviceTicks:precache.plans.reduce((sum,p)=>sum+p.cpu,0),fog:fog[0],
    ...(loadingDraw && {loadingDraw}),...(detailGraphics && {detailGraphics}),...(directWarp && {directWarp}) };
}

async function compareBootLogs(controlOutput,skipOutput,compare,label) {
  const comparisons={};
  for (const name of reportNames) {
    try {
      const [control,skip]=await Promise.all([readLog(controlOutput,name),readLog(skipOutput,name)]);
      comparisons[name]=compare(control,skip);
    } catch (error) {
      throw Error(label+' '+name+' comparison failed: '+error.message,{cause:error});
    }
  }
  return comparisons;
}

export function compareFootprintLoadDraw(controlOutput,skipOutput) {
  return compareBootLogs(controlOutput,skipOutput,compareWorkerLoadDraw,'Loading draw');
}

export function compareFootprintDetailGraphics(controlOutput,skipOutput) {
  return compareBootLogs(controlOutput,skipOutput,compareWorkerDetailGraphics,'Detail graphics');
}

export function compareFootprintDirectWarp(controlOutput,directOutput) {
  return compareBootLogs(controlOutput,directOutput,compareWorkerDirectWarp,'Direct WARP');
}

function sampler() {
  const child=spawn('pwsh.exe',['-NoProfile','-NonInteractive','-File',samplerPath],{
    windowsHide:true,stdio:['pipe','pipe','pipe'],env:workerEnvironment(),
  });
  const lines=createInterface({ input:child.stdout,crlfDelay:Infinity });
  let pending,error,sequence=0;
  const closed=new Promise(done=>child.once('close',done));
  function fail(reason) {
    error??=reason;
    pending?.reject(error);
    pending=undefined;
  }
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.stderr.on('data',()=>{});
  child.once('close',()=>fail(Error('The owned memory sampler exited')));
  lines.on('line',(line)=>{
    if (!pending) return;
    try {
      if (line.length>2048) throw Error('Unexpected memory sampler output size');
      const row=JSON.parse(line);
      if (row.sequence!==sequence || !['live','exited'].includes(row.status))
        throw Error(row.error ?? 'Unexpected memory sampler response');
      pending.resolve(row);
      pending=undefined;
    } catch (reason) { fail(reason); }
  });
  return {
    async sample(pid,exe) {
      if (error) throw error;
      assert(!pending,'Only one memory sample may be in flight');
      const job=pending=Promise.withResolvers();
      child.stdin.write(JSON.stringify({pid,exe,sequence:++sequence})+'\n');
      const timer=setTimeout(()=>fail(Error('Owned process memory sample timed out')),3000);
      try { return await job.promise; }
      finally { clearTimeout(timer); }
    },
    async close() {
      child.stdin.end();
      const timer=setTimeout(()=>child.kill(),3000);
      try { await closed; }
      finally { clearTimeout(timer); lines.close(); }
    },
  };
}

export function recordFootprintSample(boot,row,phase,elapsedMs) {
  const { started,privateBytes,workingSetBytes }=row;
  if (![started,privateBytes,workingSetBytes].every(n=>Number.isSafeInteger(n) && n>0) ||
      started<boot.notBefore-1000 || (boot.started && started!==boot.started))
    throw Error('Memory sample does not belong to the current native boot');
  boot.started=started;
  const sample={elapsedMs,privateBytes,workingSetBytes};
  const bucket=boot.phases[phase]??={samples:0,first:sample,peakPrivateBytes:0,peakWorkingSetBytes:0};
  bucket.samples++;
  bucket.last=sample;
  bucket.peakPrivateBytes=Math.max(bucket.peakPrivateBytes,privateBytes);
  bucket.peakWorkingSetBytes=Math.max(bucket.peakWorkingSetBytes,workingSetBytes);
  return sample;
}

async function runProfile(profile,{game,root,meter,signal,progress,run}) {
  const output=join(root,profile.name);
  const dest=join(output,'game');
  const exe=join(dest,'bin',engineExe);
  mkdirSync(output);
  const log=openSync(join(output,'memory.ndjson'),'wx',0o600);
  const lease=randomBytes(16).toString('hex');
  const control=new AbortController();
  const activeSignal=AbortSignal.any([signal,control.signal]);
  const epoch=performance.now();
  let child,exit,ended,active,error,restored,observerReady=false,n=0,diagnostic='';
  const stop=()=>{
    if (child?.connected) child.send({kind:'cancel',lease},()=>{});
  };
  function fail(reason) {
    error??=reason;
    control.abort(error);
  }
  const timer=setTimeout(()=>fail(Error('Native-save profile exceeded six minutes')),360_000);

  try {
    activeSignal.throwIfAborted();
    child=fork(nativeSave,[game,dest,'--combat'],{
      cwd:output,execArgv:['--import',adapter],env:workerEnvironment({...profile.env,ZM_FOOTPRINT_LEASE:lease}),
      windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],
    });
    exit=new Promise(done=>child.once('close',(code,signal)=>{
      ended={code,signal};
      done(ended);
    }));
    child.on('error',fail);
    function tail(chunk) { diagnostic=(diagnostic+chunk).slice(-3000); }
    child.stdout.on('data',tail);
    child.stderr.on('data',tail);
    activeSignal.addEventListener('abort',stop,{once:true});
    if (activeSignal.aborted) stop();
    child.on('message',(msg)=>{
      if (msg?.lease!==lease) return;
      try {
        if (msg.kind==='observer-ready') {
          assert(!observerReady,'Duplicate native observation adapter');
          observerReady=true;
        } else if (msg.kind==='boot-attempt') {
          assert(observerReady && !active && msg.boot===run.boots.length+1 && msg.boot<=2,'Unexpected native boot attempt');
          active={boot:msg.boot,phase:'startup',phases:{}};
          run.boots.push(active);
        } else if (msg.kind==='boot') {
          assert(active?.boot===msg.boot && !active.pid && Number.isSafeInteger(msg.pid) && msg.pid>0 &&
            /^\d{29}$/.test(msg.epoch) && Number.isSafeInteger(msg.notBefore),'Unexpected owned worker boot identity');
          Object.assign(active,{pid:msg.pid,epoch:msg.epoch,notBefore:msg.notBefore});
        } else if (msg.kind==='phase') {
          assert(active?.boot===msg.boot && ['combat','shutdown'].includes(msg.phase),'Unexpected worker phase');
          active.phase=msg.phase;
        } else if (msg.kind==='boot-exit') {
          if (active?.boot===msg.boot) active.exit={code:msg.code,signal:msg.signal};
        } else if (msg.kind==='boot-closed') {
          assert(active?.boot===msg.boot && msg.log===join(output,reportNames[msg.boot-1]+'.log'),'Unexpected closed engine log');
          active.log=msg.log;
          active=undefined;
        } else if (msg.kind==='restored') {
          assert(typeof msg.id==='string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(msg.id),'Missing exact corpse identity');
          restored=msg.id;
        } else if (msg.kind==='cleanup-error') throw Error(msg.message);
      } catch (reason) { fail(reason); }
    });

    while (!ended && !activeSignal.aborted) {
      if (active?.pid && !active.exit) {
        const boot=active;
        if (boot.phase==='startup' && entry(join(dest,'appdata','zonem','population-out.txt'))?.size>0)
          boot.phase='population';
        const phase=boot.phase;
        const elapsedMs=Math.round(performance.now()-epoch);
        const row=await meter.sample(boot.pid,exe);
        if (row.status==='live') {
          if (++n>maxSamples) throw Error('Native footprint sample cap exceeded');
          const sample=recordFootprintSample(boot,row,phase,elapsedMs);
          writeFileSync(log,JSON.stringify({boot:boot.boot,pid:boot.pid,phase,...sample})+'\n');
        }
      }
      await Promise.race([exit,sleep(active?.pid ? 500 : 100)]);
    }
    activeSignal.throwIfAborted();
    if (error) throw error;
    assert(ended?.code===0 && !ended.signal && restored && run.boots.length===2,'Native-save combat scenario failed');
    assert.notEqual(run.boots[0].epoch,run.boots[1].epoch,'Expected two different native worker boots');
    for (const boot of run.boots) {
      assert(boot.log && Object.keys(boot.phases).length,'Missing native memory samples or closed log');
      boot.renderer=verifyFootprintLog(await readLog(output,reportNames[boot.boot-1]),profile,boot.pid);
    }
    run.restoredCorpse=restored;
    run.ok=true;
    progress(profile.name+' completed two sampled native boots');
    return run;
  } catch (failure) {
    run.failure=failure.message;
    stop();
    throw Error(profile.name+' failed: '+failure.message+(diagnostic ? '\n'+diagnostic.trim() : ''),{cause:failure});
  } finally {
    clearTimeout(timer);
    activeSignal.removeEventListener('abort',stop);
    // Its existing stop path owns the native child. Reap the runner before
    // launching another profile, including after a disk stop or cancellation.
    if (exit) await exit;
    closeSync(log);
  }
}

function memoryDeltas(base,run) {
  return run.boots.map(({ phases },i) => Object.fromEntries(Object.entries(phases).map(([phase,after])=>{
    const before=base.boots[i].phases[phase];
    return [phase,before ? {
      peakPrivateBytes:after.peakPrivateBytes-before.peakPrivateBytes,
      peakWorkingSetBytes:after.peakWorkingSetBytes-before.peakWorkingSetBytes,
    } : null];
  })));
}

export async function runWorkerFootprint({
  live,source,build,destination,fogBypass=false,loadingDraw=false,detailGraphics=false,directWarp=false,signal,progress=()=>{},
} = {}) {
  if (process.platform!=='win32' || live!==true || !source || !build || !destination)
    throw Error('Use --live on Windows with a stopped source, verified binary directory and fresh output');
  const plan=workerFootprintPlan({fogBypass,loadingDraw,detailGraphics,directWarp});
  if (!/^[A-F0-9]{64}$/.test(plan.sha256??'')) throw Error('Verified executable SHA-256 is pending for build '+plan.id);
  const referenceProfile=plan.profiles[0].name;
  const game=resolve(source),binary=resolve(build),root=resolve(destination);
  for (const path of [game,binary,root,temp]) checkPath(path);
  if (!entry(game)?.isDirectory() || !entry(binary)?.isDirectory() || !entry(dirname(root))?.isDirectory() ||
      entry(root) || inside(game,root) || inside(binary,root) || entry(join(game,'.zonem-host.lock')) ||
      !entry(helper)?.isFile())
    throw Error('Expected stopped sources, a fresh output and dedicated/WorkerWindow.exe');
  if (entry(game).dev!==entry(dirname(root)).dev)
    throw Error('Keep the source and run root on the same archive volume');
  if (!entry(temp)) mkdirSync(temp);
  const executable=join(binary,engineExe),license=join(binary,'License.txt');
  if (!entry(executable)?.isFile() || entry(executable).size>64*1024*1024 ||
      !entry(license)?.isFile() || !entry(license).size || entry(license).size>64*1024 ||
      await sha256(executable)!==plan.sha256) throw Error('Expected the pinned build '+plan.id+' binary and its license');
  signal?.throwIfAborted();
  mkdirSync(root);
  const report={ok:false,root,build:plan.id,exeSha256:plan.sha256,runs:[],comparison:{},storage:{minimumBytes:{},samples:0}};
  const disk=new AbortController();
  const active=signal ? AbortSignal.any([signal,disk.signal]) : disk.signal;
  function pollStorage() {
    if (active.aborted) return;
    try {
      const sample=measureFootprintStorage({system:process.env.SystemRoot,temp,output:root});
      report.storage.samples++;
      for (const [name,free] of Object.entries(sample.values))
        report.storage.minimumBytes[name]=Math.min(free,report.storage.minimumBytes[name]??free);
      if (sample.stop) {
        report.storage.stop=sample.stop;
        disk.abort(Error('Worker footprint stopped at the '+sample.stop+' minimum'));
      }
    } catch (error) {
      report.storage.stop='unavailable';
      disk.abort(error);
    }
  }
  let meter,timer;
  try {
    pollStorage();
    active.throwIfAborted();
    timer=setInterval(pollStorage,500);
    const staged=provisionWorker(game,join(root,'source-staged'));
    const target=join(staged,'bin',engineExe);
    assert(entry(target)?.isFile() && entry(target).nlink===1,'Expected an independent staged executable');
    copyFileSync(executable,target);
    copyFileSync(license,join(staged,'Worker-License.txt'));
    assert.equal(await sha256(target),plan.sha256,'Staged worker executable differs from the verified build');
    pollStorage();
    active.throwIfAborted();
    meter=sampler();
    for (const profile of plan.profiles) {
      if (profile.name==='warp-fog' && !report.runs[0].boots.every(boot=>boot.renderer.fog.configured)) {
        report.fogBypass='skipped because the stock profile left fog volumes off';
        break;
      }
      pollStorage();
      active.throwIfAborted();
      const run={ name:profile.name,ok:false,boots:[] };
      report.runs.push(run);
      await runProfile(profile,{game:staged,root,meter,signal:active,progress,run});
      if (profile.env.ZONEM_WORKER_NO_FAST_GEOMETRY==='1') {
        const geometry=[];
        for (const name of reportNames) geometry.push(compareFastGeometry(
          await readLog(join(root,referenceProfile),name),await readLog(join(root,profile.name),name)));
        report.comparison[profile.name]={ geometry };
      }
      if (profile.name!==referenceProfile) for (const [i,boot] of run.boots.entries()) {
        const base=report.runs[0].boots[i];
        assert.equal(boot.renderer.featureLevel,base.renderer.featureLevel);
        assert.equal(boot.renderer.fog.configured,base.renderer.fog.configured);
        if (!boot.renderer.smallSurface) assert.deepEqual(boot.renderer.targets,base.renderer.targets);
      }
      if (profile.name!==referenceProfile) {
        const comparison=report.comparison[profile.name]??={};
        if (profile.env.ZONEM_WORKER_LOAD_DRAW==='1') {
          comparison.loadingDraw=await compareFootprintLoadDraw(join(root,referenceProfile),join(root,profile.name));
        }
        if (profile.env.ZONEM_WORKER_NO_DETAILS==='1') {
          comparison.detailGraphics=await compareFootprintDetailGraphics(join(root,referenceProfile),join(root,profile.name));
        }
        if (profile.env.ZONEM_WORKER_DIRECT_WARP==='1') {
          comparison.directWarp=await compareFootprintDirectWarp(join(root,referenceProfile),join(root,profile.name));
        }
        const baseline=profile.name==='warp-mesh-640' ? report.runs[1] : report.runs[0];
        comparison.memoryReference=baseline.name;
        comparison.memoryDeltas=memoryDeltas(baseline,run);
      }
    }
    report.ok=true;
    return report;
  } catch (error) {
    report.failure=error.message;
    throw error;
  } finally {
    clearInterval(timer);
    try { await meter?.close(); }
    finally { writeFileSync(join(root,'worker-footprint.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'}); }
  }
}

if (import.meta.main) {
  const {values}=parseArgs({options:{
    live:{type:'boolean'},source:{type:'string'},build:{type:'string'},out:{type:'string'},
    'fog-bypass':{type:'boolean'},'loading-draw':{type:'boolean'},'detail-graphics':{type:'boolean'},'direct-warp':{type:'boolean'},
  }});
  const stop=new AbortController();
  const cancel=()=>stop.abort(Error('Private footprint run interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const result=await runWorkerFootprint({live:values.live,source:values.source,build:values.build,destination:values.out,
      fogBypass:values['fog-bypass'],loadingDraw:values['loading-draw'],detailGraphics:values['detail-graphics'],
      directWarp:values['direct-warp'],signal:stop.signal,progress:console.log});
    console.log('Evidence written to '+join(result.root,'worker-footprint.json'));
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
