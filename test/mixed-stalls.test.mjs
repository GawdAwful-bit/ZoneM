import assert from 'node:assert/strict';
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { test } from 'node:test';
import { analyzeMixedStalls } from '../harness/mixed-stalls.mjs';

const row=(type,elapsedMs,extra={})=>({ v:1,type,phase:'steady',elapsedMs,...extra });
const server=(tick,overruns,maxTickMs,tickPhases)=>({ tick,overruns,maxTickMs,tickPhases });
const client=(id,maxMs,{ samples=1,tick=1,telemetryAgeMs=0,snapshotAgeMs=0 }={})=>({
  id,level:'l01_escape',tick,telemetryAgeMs,snapshotAgeMs,frameTimes:{ maxMs,samples },
});
const pressure=(tick,elapsedMs,lateMs,extra={})=>({ tick,elapsedMs,lateMs,
  checkpointMs:null,worldClockMs:null,workerClockMs:null,replicationMs:1,otherMs:0,...extra });
const timings=(recentPressure,longestTick,lateStarts=0)=>({ version:1,budgetMs:50,lateStarts,
  maxLateMs:Math.max(0,...recentPressure.map(p=>p.lateMs)),recentPressure,longestTick,
  phases:{ replicationMs:{ maxMs:999 },checkpointMs:{ maxMs:110 } },
});

function trace(t,rows,tail='') {
  const scratch=resolve('.local','temp98');
  mkdirSync(scratch,{ recursive:true });
  const dir=mkdtempSync(join(scratch,'mixed-stalls-'));
  t.after(()=>rmSync(dir,{ recursive:true,force:true,maxRetries:3 }));
  const path=join(dir,'mixed-soak.ndjson');
  writeFileSync(path,rows.map(entry=>JSON.stringify(entry)+'\r\n').join('')+tail);
  return path;
}

test('uses observation windows and counts cumulative maxima only when they increase',async (t)=>{
  const path=trace(t,[
    row('start',0),
    row('sample',1000,{ serverEpoch:0,server:server(20,0,9),humans:[client('alpha',18),client('bravo',19)] }),
    row('zone-start',2400,{ phase:'zones',id:'soak-01',from:'l01_escape',target:'l02_garbage' }),
    row('sample',4000,{ phase:'zones',serverEpoch:0,server:server(60,0,10),
      humans:[client('alpha',2500,{ samples:9 }),client('bravo',2593,{ samples:11 })] }),
    row('zone-end',4500,{ phase:'zones',id:'soak-01' }),
    row('sample',4900,{ serverEpoch:0,server:server(80,0,10),humans:[client('alpha',2500),client('bravo',2593)] }),
    row('sample',5500,{ serverEpoch:0,server:server(90,1,242.64),humans:[client('alpha',2500),client('bravo',2593)] }),
    row('restart-start',6000,{ serverEpoch:0,server:server(93,1,242.64) }),
    row('sample',7500,{ serverEpoch:1,server:server(4,0,4),humans:[client('alpha',2500),client('bravo',2593)] }),
    row('restart-end',8000,{ serverEpoch:1,server:server(10,0,4) }),
    row('summary',9000,{ ok:true,serverEpoch:1,server:server(9,0,4),after:{ serverEpoch:1,server:server(18,0,4) } }),
  ]);
  const actual=await analyzeMixedStalls(path);
  assert.equal(actual.outcome,'complete');
  assert.equal(actual.findings['client-frame-peak'].total,2);
  assert.equal(actual.findings['report-gap'].total,1);
  const [bravo,alpha]=actual.findings['client-frame-peak'].top;
  assert.equal(bravo.client,'bravo');
  assert.deepEqual(bravo.observedWindow,{ fromMs:1000,toMs:4000 });
  assert.deepEqual(bravo.possibleWindow,{ fromMs:0,toMs:4000 });
  assert.deepEqual(bravo.events.map(({ type,toMs })=>[type,toMs]),[['zone',4500]]);
  assert(bravo.related.some((r)=>r.client===alpha.client));
  assert(!bravo.related.some((r)=>r.kind.startsWith('server-')));
  assert(actual.longestEvents.restart.some(e=>e.firstEpoch===0 && e.lastEpoch===1));
  assert.deepEqual(actual.epochs.map(({ overruns,unattributedOverruns })=>[overruns,unattributedOverruns]),[[1,1],[0,0]]);
  assert.equal(actual.findings['server-pressure'],undefined);
});

test('attributes only measured tick phases and deduplicates across exports and epochs',async (t)=>{
  const start=pressure(12,5,70);
  const slow=pressure(24,130,0,{ checkpointMs:110,replicationMs:20 });
  const late=pressure(30,3,211,{ replicationMs:3 });
  const second=pressure(24,70,95,{ replicationMs:70 });
  const actual=await analyzeMixedStalls(trace(t,[
    row('sample',1000,{ serverEpoch:0,server:server(20,0,5,timings([start],start,1)),humans:[client('alpha',18)] }),
    row('pause-start',1200),
    row('sample',3000,{ serverEpoch:0,server:server(35,2,130,timings([start,slow,late],slow,3)),
      humans:[client('alpha',2200,{ samples:20,tick:35,telemetryAgeMs:2200,snapshotAgeMs:2250 })] }),
    row('pause-end',3100),
    row('sample',3200,{ serverEpoch:0,server:server(38,2,130,timings([start,slow,late],slow,3)),
      humans:[client('alpha',2200,{ samples:20,tick:35,telemetryAgeMs:2400,snapshotAgeMs:2450 })] }),
    row('restart-start',3300,{ serverEpoch:0,server:server(39,2,130,timings([slow,late],slow,3)) }),
    row('sample',3400,{ serverEpoch:1,server:server(10,0,5,timings([],null)) }),
    row('restart-end',5000,{ serverEpoch:1,server:server(27,1,70,timings([second],second,1)) }),
  ]));
  assert.equal(actual.findings['server-pressure'].total,4);
  assert.equal(actual.findings['client-telemetry-age'].total,1);
  assert.equal(actual.findings['client-telemetry-age'].top[0].ms,2400);
  assert.equal(actual.findings['client-snapshot-age'].top[0].peakAtMs,3200);
  const samples=actual.findings['server-pressure'].top;
  const checkpoint=samples.find((s)=>s.epoch===0 && s.tick===24);
  assert.equal(checkpoint.dominantPhase,'checkpointMs');
  assert.equal(checkpoint.events[0].type,'pause');
  assert(checkpoint.related.some((s)=>s.kind==='client-frame-peak'));
  assert.equal(samples.find((s)=>s.tick===30).source,'late-start-outside-callback');
  assert.equal(samples.find((s)=>s.epoch===1 && s.tick===24).dominantPhase,'replicationMs');
  assert.equal(samples.find((s)=>s.tick===12).observedWindow.fromMs,null);
  assert.deepEqual(actual.epochs.map(({ unattributedOverruns,unobservedLateStarts })=>[unattributedOverruns,unobservedLateStarts]),[[1,1],[0,0]]);
});

test('limits results, reports truncated input and refuses malformed or oversized records',async (t)=>{
  const rows=[
    row('sample',10,{ humans:[client('alpha',2000)] }),
    row('sample',100,{ humans:[client('alpha',2400)] }),
    row('sample',200,{ humans:[client('alpha',2700)] }),
    row('sample',300,{ humans:[client('alpha',3000)] }),
  ];
  const actual=await analyzeMixedStalls(trace(t,rows,'{"v":1'),{ limit:1 });
  assert.equal(actual.partialLine,true);
  assert.equal(actual.outcome,'incomplete');
  assert.equal(actual.findings['client-frame-peak'].total,3);
  assert.equal(actual.findings['client-frame-peak'].top.length,1);
  assert.equal(actual.findings['client-frame-peak'].top[0].ms,3000);
  await assert.rejects(analyzeMixedStalls(trace(t,[],'invalid\n')),/Invalid JSON on trace line 1/);
  await assert.rejects(analyzeMixedStalls(trace(t,[],'x'.repeat(513*1024)+'\n')),/exceeds the size limit/);
  await assert.rejects(analyzeMixedStalls(trace(t,[
    row('sample',1,{ serverEpoch:1,server:server(5,0,10) }),
    row('sample',2,{ serverEpoch:1,server:server(3,0,8) }),
  ])),/reset without a new epoch/);
});
