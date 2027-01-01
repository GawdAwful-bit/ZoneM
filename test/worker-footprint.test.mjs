import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,relative,resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareFootprintDetailGraphics,compareFootprintDirectWarp,compareFootprintLoadDraw,measureFootprintStorage,recordFootprintSample,
  verifyFootprintLog,workerFootprintPlan,workerFootprintProfiles } from '../harness/worker-footprint.mjs';
import { marker as detail } from '../harness/worker-detail-graphics-patch.mjs';
import { compareFastGeometry } from '../harness/worker-fast-geometry.mjs';
import { marker as driverWarp } from '../native/worker-direct-warp.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as fog } from '../native/worker-renderer-fog.mjs';
import { marker as geometry } from '../native/worker-renderer-fast-geometry.mjs';
import { marker as loadDraw } from '../native/worker-load-draw.mjs';
import { marker as offscreen } from '../native/worker-offscreen.mjs';
import { marker as precache } from '../native/worker-precache.mjs';
import { marker as software } from '../native/worker-software.mjs';

const GiB=1024n**3n;
function trace({ small=false,omit=false,fogDisabled=false,fogConfigured=true,loadingDraw,detailGraphics,directWarp }={}) {
  const controlDriver=directWarp?.mode==='control';
  return [
    `${offscreen} ${enginePin} capability-skipped`,
    ...(controlDriver ? [`${software} ${enginePin} warp adapter software no-output`] : []),
    ...(directWarp ? [`${driverWarp} ${enginePin} ${directWarp.pid} ${directWarp.mode} request`] : []),
    ...(controlDriver ? [`${software} ${enginePin} warp device-request adapter-unknown`] : []),
    `${software} ${enginePin} warp device-created software B100`,
    ...(directWarp ? [`${driverWarp} ${enginePin} ${directWarp.pid} ${directWarp.mode} verified ${controlDriver ? 1 : 0}`] : []),
    ...(small ? [`${offscreen} ${enginePin} small-surface`] : []),
    `${offscreen} ${enginePin} target ${small ? '640 360' : '1264 681'}`,
    `${fog} ${enginePin} ${fogDisabled ? 'disabled' : 'control'} configured=${fogConfigured ? 1 : 0}`,
    `${geometry} ${enginePin} ${omit ? 'omit 1 4000 1 2000 0 0 0 0' : 'control 1 4000 1 2000 2 600 2 300'}`,
    '* [x-ray]: Starting Main Loop',
    `${offscreen} ${enginePin} frame-end`,
    ...(loadingDraw ? [`${loadDraw} ${enginePin} ${loadingDraw}`] : []),
    ...(detailGraphics ? [`${detail} ${enginePin} ${detailGraphics}`] : []),
    `${precache} ${enginePin} bypass plan 1 0 0 3`,
    `${precache} ${enginePin} bypass device 1 1 3 2`,
    `${precache} ${enginePin} bypass cpu 1 2 2 1`,
    `${precache} ${enginePin} bypass device 1 3 1 0`,
    '* ZoneM worker: steady-state scene drawing and presentation disabled',
    `${offscreen} ${enginePin} destroyed`,
  ].join('\n');
}

test('three fixed WARP profiles isolate mesh and target changes and leave stock fog configured',()=>{
  const [base,mesh,small,optional]=workerFootprintProfiles(true);
  assert.deepEqual(workerFootprintProfiles().map(p=>p.name),['warp','warp-mesh','warp-mesh-640']);
  assert.deepEqual(mesh.env,{...base.env,ZONEM_WORKER_NO_FAST_GEOMETRY:'1'});
  assert.deepEqual(small.env,{...mesh.env,ZONEM_WORKER_SMALL_SURFACE:'1'});
  assert.deepEqual(optional.env,{...base.env,ZONEM_WORKER_NO_FOG_VOLUMES:'1'});
  assert.equal(base.env.ZONEM_WORKER_PRECACHE,'1');
  assert.equal(base.env.ZONEM_SHOW_WORKER,'0');
  assert.equal(verifyFootprintLog(trace(),base).fog.configured,true);
  assert.equal(verifyFootprintLog(trace({ small:true,omit:true }),small).smallSurface,true);
  assert.equal(verifyFootprintLog(trace({ fogDisabled:true }),optional).fog.mode,'disabled');
  assert.deepEqual(compareFastGeometry(trace(),trace({ omit:true,small:true })).loads,
    [{ normalBytes:'6000',fastBytesRemoved:'900',fastBuffersRemoved:4 }]);
  assert.throws(()=>verifyFootprintLog(trace(),small),/wrong target profile/);
  assert.throws(()=>verifyFootprintLog(trace().replace('destroyed','frame-end'),base),/offscreen stage/);
  assert.throws(()=>verifyFootprintLog(trace({ fogDisabled:true }),base),/configured fog evidence/);
});

test('focused loading draw runs only a control and skip pair on its verified build',()=>{
  const previous=workerFootprintPlan({fogBypass:true});
  assert.equal(previous.id,'53139429043');
  assert.equal(previous.sha256,'2FA2B347E2F55B1B5D6B8F3219B357400C3D41B29F51181497B0EEF1BEA915C9');
  assert.deepEqual(previous.profiles,workerFootprintProfiles(true));
  assert.ok(previous.profiles.every(profile=>!Object.hasOwn(profile.env,'ZONEM_WORKER_LOAD_DRAW')));

  const focused=workerFootprintPlan({loadingDraw:true});
  assert.equal(focused.id,'53154018543');
  assert.equal(focused.sha256,'1ED0F03403BB745FDAE57081C6392935A4DEAA967516A70BB2410527344A4E4C');
  assert.deepEqual(focused.profiles,[
    {name:'warp-load-control',env:{...previous.profiles[0].env,ZONEM_WORKER_LOAD_DRAW:'0'}},
    {name:'warp-load-skip',env:{...previous.profiles[0].env,ZONEM_WORKER_LOAD_DRAW:'1'}},
  ]);
  assert.throws(()=>workerFootprintPlan({fogBypass:true,loadingDraw:true}),/respective pinned builds/);
  const [control,skip]=focused.profiles;
  const log=trace({loadingDraw:'51 control 1 8 7 1 0 5 2'});
  assert.equal(verifyFootprintLog(log,control,51).loadingDraw.plans[0].eligibleSubmitted,5);
  assert.throws(()=>verifyFootprintLog(log,control,52),/owned native boot/);
  assert.throws(()=>verifyFootprintLog(log,skip,51),/mixed load draw trace/);
  assert.throws(()=>verifyFootprintLog(trace(),control,51),/No completed load draw plan/);
});

test('footprint loads both closed log pairs and requires separate fresh and restore evidence',async(t)=>{
  const parent=realpathSync.native(tmpdir());
  const root=mkdtempSync(join(parent,'worker-load-footprint-test-'));
  t.after(()=>{
    const path=realpathSync.native(root);
    assert.match(relative(parent,path),/^worker-load-footprint-test-[A-Za-z0-9]+$/);
    rmSync(path,{recursive:true,force:true,maxRetries:3});
  });
  const control=join(root,'control'),skip=join(root,'skip');
  mkdirSync(control);
  mkdirSync(skip);
  const write=(directory,boot,loadingDraw)=>writeFileSync(join(directory,boot+'.log'),trace({loadingDraw}));
  write(control,'fresh','51 control 1 8 7 1 0 5 2');
  write(skip,'fresh','52 skip 1 8 3 1 4 1 2');
  write(control,'restore','53 control 1 5 5 0 0 3 2');
  await assert.rejects(compareFootprintLoadDraw(control,skip),/restore comparison failed/);
  write(skip,'restore','54 skip 1 5 3 0 2 1 2');
  const result=await compareFootprintLoadDraw(control,skip);
  assert.equal(result.fresh.bypassedDeviceAttempts,4);
  assert.equal(result.restore.bypassedDeviceAttempts,2);
  assert.equal(result.fresh.control.pid,51);
  assert.equal(result.restore.skip.pid,54);
  write(skip,'restore','54 skip 1 3 3 0 0 1 2');
  await assert.rejects(compareFootprintLoadDraw(control,skip),/restore comparison failed: No corresponding/);
});

test('focused detail graphics selects the verified executable and isolates detail graphics',async()=>{
  const prior=workerFootprintPlan();
  const plan=workerFootprintPlan({detailGraphics:true});
  assert.equal(plan.id,'53158535610');
  assert.deepEqual(plan.profiles,[
    {name:'warp-detail-control',env:{...prior.profiles[0].env,ZONEM_WORKER_NO_DETAILS:'0'}},
    {name:'warp-detail-skip',env:{...prior.profiles[0].env,ZONEM_WORKER_NO_DETAILS:'1'}},
  ]);
  assert.ok([prior,workerFootprintPlan({loadingDraw:true}),workerFootprintPlan({fogBypass:true})].every(
    item=>item.profiles.every(profile=>!Object.hasOwn(profile.env,'ZONEM_WORKER_NO_DETAILS'))));
  for (const other of [{loadingDraw:true},{fogBypass:true}]) {
    assert.throws(()=>workerFootprintPlan({detailGraphics:true,...other}),/respective pinned builds/);
  }
  assert.equal(plan.sha256,'0E5B08532104F1DCF0C8B866B8117C1486A4A2FC0C02DBC627C02ADAA43D4AEE');
  const [control,skip]=plan.profiles;
  const log=trace({detailGraphics:'71 control 1 1 0 12 720000 8 522240 8'});
  assert.equal(verifyFootprintLog(log,control,71).detailGraphics.loads[0].bufferBytes,'522240');
  assert.throws(()=>verifyFootprintLog(log,control,72),/owned native boot/);
  assert.throws(()=>verifyFootprintLog(log,skip,71),/mixed detail graphics trace/);
  assert.throws(()=>verifyFootprintLog(trace(),control,71),/No completed detail graphics/);
});

test('detail graphics pairs verify fresh and restore allocations from separate closed logs',async(t)=>{
  const parent=realpathSync.native(tmpdir());
  const root=mkdtempSync(join(parent,'worker-detail-footprint-test-'));
  t.after(()=>{
    const path=realpathSync.native(root);
    assert.match(relative(parent,path),/^worker-detail-footprint-test-[A-Za-z0-9]+$/);
    rmSync(path,{recursive:true,force:true,maxRetries:3});
  });
  const control=join(root,'control'),skip=join(root,'skip');
  mkdirSync(control);
  mkdirSync(skip);
  const write=(directory,boot,detailGraphics)=>writeFileSync(join(directory,boot+'.log'),trace({detailGraphics}));
  write(control,'fresh','71 control 1 1 0 12 720000 8 522240 8');
  write(skip,'fresh','72 skip 1 1 1 0 0 0 0 0');
  write(control,'restore','73 control 1 1 0 11 710000 8 522240 8');
  await assert.rejects(compareFootprintDetailGraphics(control,skip),/Detail graphics restore comparison failed/);
  write(skip,'restore','74 skip 1 1 1 0 0 0 0 0');
  const result=await compareFootprintDetailGraphics(control,skip);
  assert.equal(result.fresh.loads[0].instanceBufferBytesOmitted,'522240');
  assert.equal(result.restore.loads[0].slotBytesOmitted,'710000');
  assert.equal(result.restore.skip.pid,74);
  write(skip,'restore','74 skip 1 1 0 11 710000 8 522240 8');
  await assert.rejects(compareFootprintDetailGraphics(control,skip),/restore comparison failed: Missing complete control allocation or detail bypass/);
});

test('focused direct WARP uses an isolated pair with the verified executable pin',()=>{
  const prior=workerFootprintPlan();
  const plan=workerFootprintPlan({directWarp:true});
  assert.equal(plan.id,'444484e');
  assert.deepEqual(plan.profiles,[
    {name:'warp-driver-control',env:{...prior.profiles[0].env,ZONEM_WORKER_DIRECT_WARP:'0'}},
    {name:'warp-driver-direct',env:{...prior.profiles[0].env,ZONEM_WORKER_DIRECT_WARP:'1'}},
  ]);
  for (const other of [{loadingDraw:true},{detailGraphics:true},{fogBypass:true}]) {
    assert.ok(workerFootprintPlan(other).profiles.every(profile=>!Object.hasOwn(profile.env,'ZONEM_WORKER_DIRECT_WARP')));
    assert.throws(()=>workerFootprintPlan({directWarp:true,...other}),/respective pinned builds/);
  }
  assert.equal(plan.sha256,'8838572A4BEA2877A014EE3F8BC4EEA73BDED6E9C8E7267EEF8A794513F19632');
  const [control,direct]=plan.profiles;
  const log=trace({directWarp:{mode:'control',pid:91}});
  assert.equal(verifyFootprintLog(log,control,91).directWarp.ownsFactory,true);
  assert.throws(()=>verifyFootprintLog(log,control,92),/owned native boot/);
  assert.throws(()=>verifyFootprintLog(log,direct,91),/mixed direct WARP/);
  assert.throws(()=>verifyFootprintLog(trace(),control,91),/Missing ordered WARP/);
});

test('direct WARP footprint checks explicit and driver-selected evidence for each closed boot',async(t)=>{
  const parent=realpathSync.native(tmpdir());
  const root=mkdtempSync(join(parent,'worker-direct-footprint-test-'));
  t.after(()=>{
    const path=realpathSync.native(root);
    assert.match(relative(parent,path),/^worker-direct-footprint-test-[A-Za-z0-9]+$/);
    rmSync(path,{recursive:true,force:true,maxRetries:3});
  });
  const control=join(root,'control'),direct=join(root,'direct');
  mkdirSync(control);
  mkdirSync(direct);
  const write=(directory,boot,mode,pid)=>writeFileSync(join(directory,boot+'.log'),trace({directWarp:{mode,pid}}));
  write(control,'fresh','control',91);
  write(direct,'fresh','direct',92);
  write(control,'restore','control',93);
  await assert.rejects(compareFootprintDirectWarp(control,direct),/Direct WARP restore comparison failed/);
  write(direct,'restore','direct',94);
  const result=await compareFootprintDirectWarp(control,direct);
  assert.equal(result.fresh.engineOwnedFactoriesRemoved,1);
  assert.equal(result.restore.explicitAdapterSelectionsRemoved,1);
  assert.equal(result.restore.direct.pid,94);
  write(direct,'restore','control',94);
  await assert.rejects(compareFootprintDirectWarp(control,direct),/restore comparison failed: Invalid or mixed direct WARP/);
});

test('system guard stops at or below eight GiB and needs valid volume evidence',()=>{
  const paths={system:'system',temp:'temp',output:'output'};
  for (const system of [7n*GiB,8n*GiB]) {
    assert.deepEqual(measureFootprintStorage(paths,()=>({bsize:1n,bavail:system})),
      {values:{system:Number(system)},stop:'system-reserve'});
  }
  assert.equal(measureFootprintStorage(paths,()=>({bsize:1n,bavail:9n*GiB})).stop,undefined);
  assert.throws(()=>measureFootprintStorage(paths,()=>({bsize:0n,bavail:100n})),/Invalid system/);
  assert.throws(()=>measureFootprintStorage({}),/Cannot verify system/);
});

test('memory metrics stay separate by phase and reject a replacement process using the same PID',()=>{
  const boot={notBefore:2000,phases:{}};
  recordFootprintSample(boot,{started:2050,privateBytes:1000,workingSetBytes:900},'startup',500);
  recordFootprintSample(boot,{started:2050,privateBytes:800,workingSetBytes:950},'startup',1000);
  recordFootprintSample(boot,{started:2050,privateBytes:700,workingSetBytes:600},'shutdown',1600);
  assert.equal(boot.phases.startup.samples,2);
  assert.equal(boot.phases.startup.peakPrivateBytes,1000);
  assert.equal(boot.phases.startup.peakWorkingSetBytes,950);
  assert.equal(boot.phases.shutdown.peakPrivateBytes,700);
  assert.throws(()=>recordFootprintSample(boot,{started:3000,privateBytes:1,workingSetBytes:1},'startup',2000),/current native boot/);
});

test('preloads the native-save adapter and refuses the incomplete disposable source before any boot',async (t)=>{
  const temp=resolve('.local','temp98');
  mkdirSync(temp,{recursive:true});
  const root=mkdtempSync(join(temp,'worker-footprint-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const source=join(root,'source'),destination=join(root,'worker');
  mkdirSync(source);
  const child=fork(fileURLToPath(new URL('../harness/native-save.mjs',import.meta.url)),[source,destination,'--combat'],{
    cwd:root,execArgv:['--import',new URL('../harness/worker-footprint-worker.mjs',import.meta.url).href],
    env:{...process.env,TEMP:temp,TMP:temp,ZM_FOOTPRINT_LEASE:'a'.repeat(32)},
    windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],
  });
  const events=[];
  let diagnostics='';
  child.on('message',message=>events.push(message.kind));
  child.stderr.on('data',chunk=>{ diagnostics=(diagnostics+chunk).slice(-1600); });
  const status=await new Promise((done,fail)=>{
    child.once('error',fail);
    child.once('close',done);
  });
  assert.notEqual(status,0);
  assert.deepEqual(events,['observer-ready']);
  assert.match(diagnostics,/AnomalyDX11\.exe/);
  assert.equal(existsSync(destination),false);
});
