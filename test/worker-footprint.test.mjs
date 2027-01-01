import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync,mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { measureFootprintStorage,recordFootprintSample,verifyFootprintLog,workerFootprintProfiles } from '../harness/worker-footprint.mjs';
import { compareFastGeometry } from '../harness/worker-fast-geometry.mjs';
import { enginePin } from '../native/worker-mode.mjs';
import { marker as fog } from '../native/worker-renderer-fog.mjs';
import { marker as geometry } from '../native/worker-renderer-fast-geometry.mjs';
import { marker as offscreen } from '../native/worker-offscreen.mjs';
import { marker as precache } from '../native/worker-precache.mjs';
import { marker as software } from '../native/worker-software.mjs';

const GiB=1024n**3n;
function trace({ small=false,omit=false,fogDisabled=false,fogConfigured=true }={}) {
  return [
    `${offscreen} ${enginePin} capability-skipped`,
    `${software} ${enginePin} warp device-created software B100`,
    ...(small ? [`${offscreen} ${enginePin} small-surface`] : []),
    `${offscreen} ${enginePin} target ${small ? '640 360' : '1264 681'}`,
    `${fog} ${enginePin} ${fogDisabled ? 'disabled' : 'control'} configured=${fogConfigured ? 1 : 0}`,
    `${geometry} ${enginePin} ${omit ? 'omit 1 4000 1 2000 0 0 0 0' : 'control 1 4000 1 2000 2 600 2 300'}`,
    '* [x-ray]: Starting Main Loop',
    `${offscreen} ${enginePin} frame-end`,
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
