import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { basename,dirname,join,resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeMixedStalls,readMixedTraceRecords } from './mixed-stalls.mjs';
import { fileArtifacts,fileCallers,fileErrors,fileKinds } from './mixed-stall-files.mjs';

const sources=new Set(['fs','sqlite','runtime']);
const kinds=['server-pressure','report-gap','client-frame-peak','client-telemetry-age','client-snapshot-age'];
const round=n=>Math.round(n*1000)/1000;
const finite=n=>typeof n==='number' && Number.isFinite(n);
const maxClockSpreadMs=25;

async function scan(path,visit,signal) {
  const pid=Number(/^node-(\d+)\.ndjson$/.exec(basename(path))?.[1]);
  let header,rows=0,partial=false,dropped=0,minWallOffset=Infinity,maxWallOffset=-Infinity,stopped=false;
  for await (const { row,number,partial:incomplete } of readMixedTraceRecords(path,signal)) {
    if (incomplete) { partial=true; continue; }
    assert(row?.v===1 && !stopped,'Invalid probe record at line '+number);
    if (!header) {
      assert(row.type==='start' && row.pid===pid && ['reporter','controller'].includes(row.role) &&
        Number.isSafeInteger(row.parentPid) && finite(row.atMs),'Invalid probe identity');
      header=row;
    } else {
      assert(['anchor','span','delay','heartbeat','stop'].includes(row.type),'Unknown probe record at line '+number);
      if (row.type==='span' || row.type==='delay') {
        assert(finite(row.fromMs) && finite(row.toMs) && row.toMs>row.fromMs && row.fromMs>=header.atMs-5,
          'Invalid probe interval at line '+number);
        if (row.type==='span') {
          assert(sources.has(row.source) && typeof row.operation==='string' && /^[a-zA-Z]{1,24}$/.test(row.operation) &&
            (row.source==='fs' ? fileKinds.has(row.detail) : row.detail===undefined), 'Invalid probe source at line '+number);
          assert((row.artifact===undefined || (row.source==='fs' && fileArtifacts.get(row.artifact)===row.detail)) &&
            (row.caller===undefined || (row.source==='fs' && fileCallers.has(row.caller))) &&
            (row.error===undefined || (row.source==='fs' && fileErrors.has(row.error))) &&
            (row.syncMs===undefined || (row.source==='fs' && row.operation==='writeFileSync' &&
              finite(row.syncMs) && row.syncMs>0 && row.syncMs<=row.toMs-row.fromMs+1)), 'Invalid probe operation detail at line '+number);
        } else assert(finite(row.threadCpuMs) && row.threadCpuMs>=0,'Invalid probe thread CPU at line '+number);
      }
      if (row.type==='heartbeat') {
        assert(finite(row.atMs) && finite(row.wallOffsetMs),'Invalid probe clock check');
      }
      if (row.type==='stop') stopped=true;
    }
    if ((row.type==='start' || row.type==='heartbeat') && finite(row.wallOffsetMs)) {
      minWallOffset=Math.min(minWallOffset,row.wallOffsetMs);
      maxWallOffset=Math.max(maxWallOffset,row.wallOffsetMs);
    }
    if (row.dropped!==undefined) {
      assert(Number.isSafeInteger(row.dropped) && row.dropped>=0,'Invalid dropped probe record count');
      dropped+=row.dropped;
    }
    rows++;
    visit(row,header);
  }
  assert(header,'Empty probe file');
  const clockSpreadMs=Number.isFinite(minWallOffset) ? round(maxWallOffset-minWallOffset) : null;
  const clockOffsetMs=clockSpreadMs===null ? null : round((minWallOffset+maxWallOffset)/2);
  return { pid,role:header.role,parentPid:header.parentPid,rows,partial,dropped,stopped,clockSpreadMs,clockOffsetMs };
}

export async function attributeMixedStalls(trace,directory,{ gapMs=2000,limit=12,signal }={}) {
  const run=basename(dirname(resolve(trace)));
  assert(/^playtest-\d{10,16}$/.test(run),'Use the original completed playtest directory');
  const paths=(await readdir(directory,{ withFileTypes:true })).filter(item => item.isFile() && /^node-\d+\.ndjson$/.test(item.name));
  assert(paths.length>0 && paths.length<=65,'Expected 1 to 65 private probe files');
  const analysis=await analyzeMixedStalls(trace,{ gapMs,limit,signal });
  const candidates=[];
  const logs=[];
  for (const { name } of paths) {
    let min=Infinity,nextMin=Infinity,max=-Infinity,count=0,last=-1;
    const path=join(directory,name);
    const log=await scan(path,(row,head) => {
      if (row.type!=='anchor' || row.run!==run) return;
      assert(head.role==='reporter' && finite(row.atMs) && finite(row.elapsedMs) && row.elapsedMs>=0 && row.elapsedMs>=last,
        'Invalid mixed trace clock anchor');
      const offset=row.atMs-row.elapsedMs;
      if (offset<min) { nextMin=min; min=offset; }
      else nextMin=Math.min(nextMin,offset);
      max=Math.max(max,offset);
      last=row.elapsedMs;
      count++;
    },signal);
    logs.push({ ...log,path });
    if (count) candidates.push({ pid:log.pid,min,nextMin,max,count,clockSpreadMs:log.clockSpreadMs });
  }
  assert.equal(candidates.length,1,'Expected one reporter matching this trace');
  const anchor=candidates[0];
  assert(anchor.count>=2 && anchor.nextMin-anchor.min<=maxClockSpreadMs && (anchor.clockSpreadMs??0)<=maxClockSpreadMs,
    'Reporter clock anchors are missing or unstable');
  const epochPids=new Map(analysis.epochs.map(epoch => [epoch.epoch,epoch.controllerPid]));
  const reporter=logs.find(log => log.pid===anchor.pid);
  const children=logs.filter(log => log.role==='controller' && log.parentPid===reporter.pid &&
    [...epochPids.values()].includes(log.pid));
  const hasSeparateController=logs.some(log => log.role==='controller' && log.parentPid===reporter.pid) ||
    analysis.epochs.some(epoch => epoch.controllerPid || epoch.controllerPidAmbiguous);
  // Serialization happens before interception. Favor the fastest reports and
  // retain the full spread so slow observations remain visible in the output.
  const offset=anchor.min;
  const clockMargin=anchor.nextMin-anchor.min+5;
  const findings=kinds.flatMap(kind => (analysis.findings[kind]?.top ?? []).map(item => {
    const { fromMs,toMs }=item.possibleWindow;
    const firstEpoch=item.firstEpoch ?? item.epoch;
    const associated=new Set([...epochPids].filter(([epoch]) => firstEpoch<=epoch && epoch<=item.epoch).map(([,pid])=>pid));
    const pids=new Set([reporter.pid,...children.filter(log => associated.has(log.pid)).map(log=>log.pid)]);
    return { kind,epoch:item.epoch,tick:item.tick,client:item.client,phase:item.phase,ms:item.ms,
      possibleWindow:item.possibleWindow,pids,from:fromMs===null ? null : offset+fromMs-(item.lateMs ?? 0),to:offset+toMs,
      probeMatches:{},...(fromMs===null && { reason:'no-lower-time-bound' }) };
  }));

  for (const log of [reporter,...children]) {
    if ((log.clockSpreadMs??0)>maxClockSpreadMs || (log.clockOffsetMs!==null && reporter.clockOffsetMs!==null &&
      Math.abs(log.clockOffsetMs-reporter.clockOffsetMs)>maxClockSpreadMs)) { log.excluded='clock-drift'; continue; }
    await scan(log.path,row => {
      if (row.type!=='span' && row.type!=='delay') return;
      for (const item of findings) {
        if (item.from===null || !item.pids.has(log.pid)) continue;
        const possibleOverlap=Math.min(item.to+clockMargin,row.toMs)-Math.max(item.from-clockMargin,row.fromMs);
        if (possibleOverlap<=0) continue;
        const overlap=Math.min(item.to,row.toMs)-Math.max(item.from,row.fromMs);
        const source=row.type==='delay' ? 'timer-delay' : row.source==='fs' ? 'fs/'+(row.detail ?? 'other-file') : row.source;
        const controller=log.role==='controller' || !hasSeparateController;
        const role=log.role==='reporter' && controller ? 'reporter-and-controller' : log.role;
        const key=log.pid+'/'+source;
        const group=item.probeMatches[key] ??= { source,role,pid:log.pid,count:0,top:[] };
        group.count++;
        group.top.push({ fromMs:round(row.fromMs-offset),toMs:round(row.toMs-offset),durationMs:round(row.toMs-row.fromMs),
          overlapMs:round(Math.max(0,overlap)),...(row.type==='delay' ? { threadCpuMs:row.threadCpuMs,intervalMs:row.intervalMs } :
            { operation:row.operation,...(row.artifact && { artifact:row.artifact }),...(row.caller && { caller:row.caller }),
              ...(row.error && { error:row.error }),...(row.syncMs && { syncMs:round(row.syncMs) }) }) });
        group.top.sort((a,b)=>b.overlapMs-a.overlapMs || a.fromMs-b.fromMs);
        if (group.top.length>4) group.top.pop();
      }
    },signal);
  }
  return { version:1,run,gapMs,outcome:analysis.outcome,anchors:anchor.count,clockMarginMs:round(clockMargin),
    anchorOffsetSpreadMs:round(anchor.max-anchor.min),
    separateController:hasSeparateController,epochs:analysis.epochs,
    probes:[reporter,...children].map(({ path,...log })=>log),
    findings:findings.map(({ pids,from,to,probeMatches,...item }) => ({ ...item,probeMatches:Object.values(probeMatches) })) };
}

if (import.meta.main) {
  const { positionals,values }=parseArgs({ allowPositionals:true,options:{ 'gap-ms':{ type:'string' },limit:{ type:'string' } } });
  if (positionals.length!==2) throw Error('Usage: node harness/mixed-stall-attribution.mjs TRACE PROBES [--gap-ms 2000] [--limit 12]');
  const [trace,probes]=positionals;
  const result=await attributeMixedStalls(trace,probes,{
    ...(values['gap-ms']!==undefined && { gapMs:Number(values['gap-ms']) }),
    ...(values.limit!==undefined && { limit:Number(values.limit) }),
  });
  console.log(JSON.stringify(result,null,2));
}
