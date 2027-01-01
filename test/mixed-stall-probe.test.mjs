import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join,resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { attributeMixedStalls } from '../harness/mixed-stall-attribution.mjs';
import { startMixedStallProbe } from '../harness/mixed-stall-probe.mjs';

const run='playtest-1798805522028';
const pause=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);

function workspace(t) {
  const scratch=resolve('.local','temp98');
  fs.mkdirSync(scratch,{ recursive:true });
  const root=fs.mkdtempSync(join(scratch,'test-stall-probe-'));
  t.after(()=>fs.rmSync(root,{ recursive:true,force:true }));
  const reports=join(root,run),sidecars=join(root,'probe');
  fs.mkdirSync(reports);
  fs.mkdirSync(sidecars);
  return { sidecars,trace:join(reports,'mixed-soak.ndjson'),mailbox:join(root,'population-out.txt') };
}

function writeRows(path,rows) {
  fs.writeFileSync(path,rows.map(row=>JSON.stringify({ v:1,...row })).join('\n')+'\n');
}

test('records synchronous SQLite, mailbox reads and same-thread delay without copying their contents',async t=>{
  const { sidecars,trace,mailbox }=workspace(t);
  const originalRead=fs.readFileSync;
  fs.writeFileSync(mailbox,'private mailbox payload');
  fs.readFileSync=function (file,...args) {
    if (file===mailbox) pause(45);
    return Reflect.apply(originalRead,this,[file,...args]);
  };
  const stop=startMixedStallProbe({ directory:sidecars,role:'reporter' });
  try {
    const db=new DatabaseSync(':memory:');
    try {
      db.function('hold',value=>{ pause(35); return value; });
      assert.equal(db.prepare('SELECT hold(?) AS value /* private SQL payload */').get('private bind').value,'private bind');
      assert.equal(fs.readFileSync(mailbox,'utf8'),'private mailbox payload');
    } finally { db.close(); }
    const fd=fs.openSync(trace,'wx');
    try { fs.writeFileSync(fd,'{"v":1,"type":"sample","phase":"steady","elapsedMs":12.34,"private":true}\n'); }
    finally { fs.closeSync(fd); }
    await sleep(55);
  } finally {
    await stop();
    fs.readFileSync=originalRead;
  }
  const data=fs.readFileSync(join(sidecars,`node-${process.pid}.ndjson`),'utf8');
  const rows=data.trim().split('\n').map(JSON.parse);
  assert(rows.some(row=>row.type==='span' && row.source==='sqlite' && row.operation==='get' && row.toMs-row.fromMs>=30));
  assert(rows.some(row=>row.type==='span' && row.source==='fs' && row.detail==='native-mailbox' && row.toMs-row.fromMs>=40));
  assert(rows.some(row=>row.type==='delay' && row.intervalMs>=60 && row.threadCpuMs>=0));
  assert(rows.some(row=>row.type==='anchor' && row.run===run && row.elapsedMs===12.34));
  assert.equal(rows.at(-1).type,'stop');
  assert.doesNotMatch(data,/private|population-out|SELECT|hold\(/);
});

function comparison(t) {
  const { trace,sidecars }=workspace(t);
  const origin=1_800_000_000_000;
  const timing=(tick,lateMs)=>({ version:1,budgetMs:50,lateStarts:lateMs?1:0,maxLateMs:lateMs,
    ...(lateMs && { recentPressure:[{ tick,elapsedMs:2,lateMs,replicationMs:2 }] }) });
  const sample=(elapsedMs,serverEpoch,pid,tick,lateMs)=>({ type:'sample',phase:'steady',elapsedMs,serverEpoch,
    controllerProcess:{ pid },server:{ tick,overruns:0,maxTickMs:2,tickPhases:timing(tick,lateMs) },
    humans:[{ id:'alpha',frameTimes:{ maxMs:40 } }] });
  writeRows(trace,[sample(100,0,200,10,100),sample(1000,0,200,30,0),sample(1900,0,200,49,173),
    sample(2100,1,201,3,0),sample(3000,1,201,20,190),{ type:'summary',phase:'steady',elapsedMs:3200,ok:true,serverEpoch:1 }]);
  function sidecar(pid,role,records,parentPid=100) {
    const path=join(sidecars,`node-${pid}.ndjson`);
    writeRows(path,[{ type:'start',role,pid,parentPid,atMs:origin-1000 },...records]);
    return path;
  }
  const anchor=elapsedMs=>({ type:'anchor',run,elapsedMs,atMs:origin+elapsedMs });
  const span=(from,to,source='sqlite',detail)=>({ type:'span',fromMs:origin+from,toMs:origin+to,source,operation:'test',...(detail && {detail}) });
  sidecar(100,'reporter',[anchor(100),anchor(3000),span(1330,1400,'fs','native-mailbox'),
    { type:'delay',fromMs:origin+1350,toMs:origin+1600,intervalMs:275,threadCpuMs:12 }]);
  sidecar(200,'controller',[span(1450,1580),span(2700,2900)]);
  sidecar(201,'controller',[span(1300,1500),span(2550,2620,'runtime')]);
  sidecar(202,'controller',[span(1420,1500)],999);
  return { trace,sidecars,sidecar,anchor,origin };
}

test('aligns reporter and per-epoch controller intervals without assigning causal ownership',async t=>{
  const { trace,sidecars }=comparison(t);
  const result=await attributeMixedStalls(trace,sidecars,{ gapMs:700 });
  assert.deepEqual(result.probes.map(p=>p.pid),[100,200,201]);
  assert.equal(result.anchors,2);
  const early=result.findings.find(finding=>finding.tick===10);
  assert.equal(early.reason,'no-lower-time-bound');
  assert.deepEqual(early.probeMatches,[]);
  const first=result.findings.find(finding=>finding.tick===49);
  assert.deepEqual(first.probeMatches.map(match=>[match.pid,match.source]),[
    [100,'fs/native-mailbox'],[100,'timer-delay'],[200,'sqlite'],
  ]);
  assert.equal(first.probeMatches[2].top[0].overlapMs,130);
  const second=result.findings.find(finding=>finding.epoch===1 && finding.kind==='server-pressure');
  assert.deepEqual(second.probeMatches.map(match=>[match.pid,match.source]),[[201,'runtime']]);
  assert(result.findings.some(finding=>finding.kind==='report-gap'));
});

test('rejects mixed runs or unstable reporting clocks and excludes a drifting controller',async t=>{
  const { trace,sidecars,sidecar,anchor,origin }=comparison(t);
  const heart=(ms,delta)=>({ type:'heartbeat',atMs:origin+ms,wallOffsetMs:delta });
  sidecar(201,'controller',[heart(2200,0),heart(2400,200)]);
  const isolated=await attributeMixedStalls(trace,sidecars);
  assert.equal(isolated.probes.find(probe=>probe.pid===201).excluded,'clock-drift');
  assert(!isolated.findings.some(finding=>finding.probeMatches.some(match=>match.pid===201)));
  const displaced=anchor(3000);
  displaced.atMs+=500;
  sidecar(100,'reporter',[anchor(100),displaced]);
  await assert.rejects(attributeMixedStalls(trace,sidecars),/anchors are missing or unstable/);
  sidecar(100,'reporter',[anchor(100),anchor(2000),displaced]);
  assert.equal((await attributeMixedStalls(trace,sidecars)).anchorOffsetSpreadMs,500);
  sidecar(100,'reporter',[anchor(100),anchor(3000)]);
  sidecar(102,'reporter',[anchor(100),anchor(3000)]);
  await assert.rejects(attributeMixedStalls(trace,sidecars),/one reporter matching/);
});
