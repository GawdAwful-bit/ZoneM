import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const lineLimit = 512 * 1024;
const contextLimit = 128;
const relatedLimit = 8;
const historyLimit = 256;
const phases = ['checkpointMs','worldClockMs','workerClockMs','replicationMs','otherMs'];
const contextTypes = new Set(['zone','restart','drop','churn','pause','hard-stop']);
const clientKinds = new Set(['client-frame-peak','client-telemetry-age','client-snapshot-age']);
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const validId = (value) => typeof value === 'string' && idPattern.test(value);
const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const rounded = (n) => Math.round(n*1000)/1000;
const window = (fromMs,toMs) => ({ fromMs,toMs });

export async function* readMixedTraceRecords(path,signal) {
  const stat = await lstat(path);
  if (!stat.isFile()) throw Error('Use a regular mixed-soak.ndjson file');
  if (!stat.size) return;
  let pending = Buffer.alloc(0),number=0;
  // Fix the readable extent at open so an incomplete trace stays bounded.
  const stream = createReadStream(path,{ end: stat.size-1,highWaterMark: 64*1024,signal });
  for await (const chunk of stream) {
    let offset=0;
    while (offset < chunk.length) {
      const eol=chunk.indexOf(10,offset);
      const part=chunk.subarray(offset,eol === -1 ? chunk.length : eol);
      if (pending.length+part.length > lineLimit) throw Error('Trace line '+(number+1)+' exceeds the size limit');
      if (eol === -1) {
        pending=Buffer.concat([pending,part]);
        break;
      }
      number++;
      offset=eol+1;
      const bytes=pending.length ? Buffer.concat([pending,part]) : part;
      pending=Buffer.alloc(0);
      const line=bytes.toString('utf8').trimEnd();
      if (!line) continue;
      let row;
      try { row=JSON.parse(line); }
      catch { throw Error('Invalid JSON on trace line '+number); }
      yield { row,number };
    }
  }
  if (pending.length) yield { partial: true,number: number+1 };
}

function intersects(a,b) {
  return a.fromMs !== null && b.fromMs !== null && a.fromMs < b.toMs && b.fromMs < a.toMs;
}

function overlapEpoch(a,b) {
  return a.firstEpoch <= b.epoch && b.firstEpoch <= a.epoch;
}

function measuredTick(sample,budget) {
  const overrun=sample.elapsedMs>budget,late=sample.lateMs>budget;
  const times=Object.fromEntries(phases.map((phase)=>[phase,finite(sample[phase]) ? sample[phase] : null]));
  const ranked=phases.filter((phase)=>times[phase]!==null).sort((a,b)=>times[b]-times[a]);
  const dominant=overrun && ranked.length && times[ranked[0]]>0 ? ranked[0] : null;
  return { durationMs: sample.elapsedMs,lateMs: sample.lateMs,overrun,late,
    source: dominant ?? (late && !overrun ? 'late-start-outside-callback' : 'unresolved'),
    ...(dominant && { dominantPhase: dominant }),phases: times };
}

export async function analyzeMixedStalls(path,{ gapMs = 2000,limit = 12,signal } = {}) {
  if (typeof path !== 'string' || !path || !Number.isSafeInteger(gapMs) || gapMs<1 || gapMs>60_000 ||
      !Number.isSafeInteger(limit) || limit<1 || limit>64) throw Error('Invalid mixed stall analyzer options');
  const epochs=new Map(),humans=new Map(),contexts=new Map(),findings=new Map(),eventWindows=new Map();
  const events=[],recent=[];
  const report={
    version:1,gapMs,lines:0,outcome:'incomplete',partialLine:false,
    eventCounts:{},contextHistoryEvictions:0,correlationHistoryEvictions:0,
  };
  let at=-1,epoch=0,previousReport,number=0;

  function summarize(item) {
    const { kind,client,source,epoch,tick,phase,observedAtMs }=item;
    return { kind,epoch,phase,observedAtMs,ms:item.ms,...(client && {client}),
      ...(tick!==undefined && {tick}),...(item.count!==undefined && {count:item.count}),...(source && {source}) };
  }

  function rank(group,item) {
    if (!group.top.includes(item)) group.top.push(item);
    group.top.sort((a,b)=>(b.count ?? b.ms)-(a.count ?? a.ms) || a.observedAtMs-b.observedAtMs);
    if (group.top.length>limit) group.top.pop();
  }

  function remember(item) {
    const group=findings.get(item.kind) ?? { total:0,top:[] };
    findings.set(item.kind,group);
    group.total++;
    item.related=[];
    item.events=[...events,...contexts.values()]
      .filter((event)=>intersects(item.possibleWindow,window(event.fromMs,event.toMs ?? at)))
      .slice(-relatedLimit);
    for (const other of recent) {
      if (item.kind === other.kind && item.client === other.client) continue;
      if (item.kind === 'server-tick-peak' || other.kind === 'server-tick-peak') continue;
      if (!(clientKinds.has(item.kind) || clientKinds.has(other.kind)) &&
          !(item.kind === 'report-gap' || other.kind === 'report-gap')) continue;
      if (!overlapEpoch(item,other) || !intersects(item.possibleWindow,other.possibleWindow)) continue;
      if (item.related.length<relatedLimit) item.related.push(summarize(other));
      if (other.related.length<relatedLimit) other.related.push(summarize(item));
    }
    recent.push(item);
    if (recent.length>historyLimit) {
      recent.shift();
      report.correlationHistoryEvictions++;
    }
    rank(group,item);
    return item;
  }

  function context(row) {
    const match=/^([a-z-]+)-(start|end)$/.exec(row.type);
    if (!match || !contextTypes.has(match[1])) return;
    const [type,action]=match.slice(1);
    const id=validId(row.id) ? row.id : undefined;
    const key=type+':'+(id ?? '');
    if (action === 'start') {
      report.eventCounts[type]=(report.eventCounts[type] ?? 0)+1;
      if (contexts.has(key) || contexts.size>=contextLimit) throw Error('Invalid interruption start on line '+number);
      contexts.set(key,{ type,fromMs:at,toMs:null,firstEpoch:epoch,lastEpoch:epoch,
        ...(id && { id }),...(type==='zone' && {
          from:validId(row.from) ? row.from : null,target:validId(row.target) ? row.target : null,
        }) });
    } else {
      const event=contexts.get(key);
      if (!event) return;
      Object.assign(event,{ toMs:at,lastEpoch:epoch,ms:rounded(at-event.fromMs) });
      contexts.delete(key);
      const group=eventWindows.get(type) ?? { top:[] };
      eventWindows.set(type,group);
      rank(group,event);
      events.push(event);
      if (events.length>contextLimit) {
        events.shift();
        report.contextHistoryEvictions++;
      }
    }
  }

  function observeHuman(row,h) {
    if (!validId(h?.id)) throw Error('Invalid observer ID on line '+number);
    let human=humans.get(h.id);
    if (!human) {
      if (humans.size>=2) throw Error('Mixed trace contains more than two human observers');
      human={ id:h.id,peak:0,age:{},episodes:{ telemetryAgeMs:0,snapshotAgeMs:0 } };
      humans.set(h.id,human);
    }
    const observed=window(human.at ?? null,at);
    const base={ client:h.id,phase:row.phase,epoch,firstEpoch:human.epoch ?? epoch,
      observedAtMs:at,level:validId(h.level) ? h.level : null,observerTick:integer(h.tick) ? h.tick : null,
      telemetryAgeMs:finite(h.telemetryAgeMs) ? h.telemetryAgeMs : null,
      snapshotAgeMs:finite(h.snapshotAgeMs) ? h.snapshotAgeMs : null,
      missedBatches:integer(h.missedBatches) ? h.missedBatches : null };
    const max=h.frameTimes?.maxMs;
    if (finite(max) && max>human.peak) {
      human.peak=max;
      if (max>gapMs) remember({ ...base,kind:'client-frame-peak',ms:max,observedWindow:observed,
        possibleWindow:window(observed.fromMs===null ? null : rounded(Math.max(0,observed.fromMs-max)),at),
        source:'native-update-interval-maximum' });
    }
    for (const [field,kind] of [['telemetryAgeMs','client-telemetry-age'],['snapshotAgeMs','client-snapshot-age']]) {
      const value=h[field];
      if (!finite(value) || value<=gapMs) {
        delete human.age[field];
        continue;
      }
      const marker=field==='telemetryAgeMs' && integer(h.frameTimes?.samples) ? h.frameTimes.samples
        : field==='snapshotAgeMs' && integer(h.tick) ? epoch+':'+h.tick : undefined;
      let current=human.age[field];
      if (current && marker!==undefined && current.marker!==undefined && marker!==current.marker) current=undefined;
      if (current && value<=current.evidence.ms) continue;
      const location=window(rounded(Math.max(0,at-value)),at);
      if (!current) human.episodes[field]++;
      const evidence={ ...base,kind,ms:value,observedWindow:observed,possibleWindow:location,
        source: kind==='client-telemetry-age' ? 'no-new-native-telemetry-batch' : 'no-new-network-snapshot' };
      if (!current) human.age[field]={ marker,evidence:remember(evidence) };
      else {
        // Keep the first threshold crossing and record the largest sampled age
        // separately. Repeated samples of the same episode are one finding.
        current.evidence.ms=value;
        current.evidence.peakAtMs=at;
        current.evidence.peakWindow=location;
        rank(findings.get(kind),current.evidence);
      }
    }
    human.at=at;
    human.epoch=epoch;
  }

  function observeServer(row,stats) {
    if (!integer(stats?.tick) || !integer(stats.overruns) || !finite(stats.maxTickMs)) return;
    let run=epochs.get(epoch);
    if (!run) {
      if (epochs.size>=64) throw Error('Mixed trace contains more than 64 controller epochs');
      run={ epoch,firstAtMs:at,baselineOverruns:stats.overruns,visibleOverruns:0,
        detailedOverruns:0,detailedLateStarts:0,highWater:0 };
      epochs.set(epoch,run);
    }
    if (run.tick>stats.tick || run.overruns>stats.overruns || run.maxTickMs>stats.maxTickMs)
      throw Error('Server counters reset without a new epoch on line '+number);
    const pid=row.controllerProcess?.pid;
    if (integer(pid) && pid>0 && !run.controllerPidAmbiguous) {
      if (run.controllerPid && run.controllerPid!==pid) {
        run.controllerPidAmbiguous=true;
        delete run.controllerPid;
      } else run.controllerPid=pid;
    }
    const base={ epoch,firstEpoch:epoch,phase:row.phase,observedAtMs:at,
      observedWindow:window(run.lastAtMs ?? null,at),possibleWindow:window(run.lastAtMs ?? null,at) };
    if (run.overruns!==undefined && stats.overruns>run.overruns) {
      const count=stats.overruns-run.overruns;
      run.visibleOverruns+=count;
      remember({ ...base,kind:'server-overruns',ms:stats.maxTickMs>run.maxTickMs
        ? stats.maxTickMs : null,count,source:'cumulative-overrun-counter',tickRange:[run.tick+1,stats.tick] });
    }
    if (stats.maxTickMs>0 && stats.maxTickMs>(run.maxTickMs ?? 0))
      remember({ ...base,kind:'server-tick-peak',ms:stats.maxTickMs,source:'cumulative-tick-maximum' });

    const timing=stats.tickPhases;
    if (timing?.version===1 && finite(timing.budgetMs) && timing.budgetMs>0) {
      run.budgetMs=timing.budgetMs;
      run.lateStarts=integer(timing.lateStarts) ? timing.lateStarts : null;
      run.maxLateMs=finite(timing.maxLateMs) ? timing.maxLateMs : null;
      run.phaseMaxima=Object.fromEntries(phases.map((name)=>[
        name,finite(timing.phases?.[name]?.maxMs) ? timing.phases[name].maxMs : null,
      ]));
      const samples=new Map();
      for (const item of [...(Array.isArray(timing.recentPressure) ? timing.recentPressure.slice(-8) : []),timing.longestTick]) {
        if (integer(item?.tick) && item.tick<=stats.tick && finite(item.elapsedMs) && finite(item.lateMs))
          samples.set(item.tick,item);
      }
      for (const item of [...samples.values()].sort((a,b)=>a.tick-b.tick)) {
        if (item.tick===timing.longestTick?.tick && item.tick!==run.longestTick?.tick) {
          run.longestTick={ tick:item.tick,...measuredTick(item,timing.budgetMs),
            observedWindow:window(run.tick===undefined || item.tick<=run.tick ? null : run.lastAtMs,at) };
        }
        if (item.tick<=run.highWater) continue;
        run.highWater=item.tick;
        const detail=measuredTick(item,timing.budgetMs);
        if (!detail.overrun && !detail.late) continue;
        if (detail.overrun) run.detailedOverruns++;
        if (detail.late) run.detailedLateStarts++;
        const range=window(run.tick===undefined || item.tick<=run.tick ? null : run.lastAtMs,at);
        remember({ ...base,...detail,kind:'server-pressure',ms:Math.max(detail.durationMs,detail.lateMs),tick:item.tick,
          observedWindow:range,possibleWindow:range });
      }
    }
    Object.assign(run,{ tick:stats.tick,overruns:stats.overruns,maxTickMs:stats.maxTickMs,lastAtMs:at });
  }

  function observe(row) {
    if (row.server) observeServer(row,row.server);
    if (!Array.isArray(row.humans)) return;
    if (row.humans.length>2 || new Set(row.humans.map((h)=>h?.id)).size!==row.humans.length)
      throw Error('Invalid observer set on line '+number);
    if (previousReport && at-previousReport.at>gapMs) remember({
      kind:'report-gap',ms:rounded(at-previousReport.at),phase:row.phase,epoch,firstEpoch:previousReport.epoch,
      observedAtMs:at,observedWindow:window(previousReport.at,at),possibleWindow:window(previousReport.at,at),
      source:'gap-between-harness-reports',
    });
    previousReport={ at,epoch };
    for (const h of row.humans) observeHuman(row,h);
  }

  for await (const record of readMixedTraceRecords(path,signal)) {
    number=record.number;
    if (record.partial) { report.partialLine=true; continue; }
    const { row }=record;
    if (row?.v!==1 || !validId(row.type) || !validId(row.phase) || !finite(row.elapsedMs) || row.elapsedMs<at)
      throw Error('Invalid or out-of-order mixed trace line '+number);
    if (row.serverEpoch!==undefined) {
      if (!integer(row.serverEpoch) || row.serverEpoch<epoch) throw Error('Invalid server epoch on line '+number);
      epoch=row.serverEpoch;
    }
    at=row.elapsedMs;
    report.lines++;
    context(row);
    if (row.type==='summary') {
      report.outcome=row.ok===true ? 'complete' : 'failed';
      const after=row.after;
      if (after && (after.serverEpoch===undefined || after.serverEpoch===epoch)) observe({ ...after,phase:row.phase });
      else observe(row);
    } else observe(row);
    if (row.type==='failure' || row.type==='cleanup-failure') report.outcome='failed';
  }
  report.elapsedMs=at<0 ? null : at;
  report.openEvents=[...contexts.values()];
  report.longestEvents=Object.fromEntries([...eventWindows].map(([type,{ top }])=>[type,top]));
  report.humans=[...humans.values()].map(({ id,peak,episodes })=>({ id,maxFrameMs:peak || null,ageEpisodes:episodes }));
  report.epochs=[...epochs.values()].map(({ highWater,...run })=>({ ...run,
    unattributedOverruns:Math.max(0,run.overruns-run.detailedOverruns),
    ...(integer(run.lateStarts) && { unobservedLateStarts:Math.max(0,run.lateStarts-run.detailedLateStarts) }),
  }));
  report.findings=Object.fromEntries(findings);
  return report;
}

if (import.meta.main) {
  const { positionals,values }=parseArgs({
    allowPositionals:true,options:{ 'gap-ms':{type:'string'},limit:{type:'string'} },
  });
  if (positionals.length!==1) throw Error('Usage: node harness/mixed-stalls.mjs TRACE [--gap-ms 2000] [--limit 12]');
  const report=await analyzeMixedStalls(positionals[0],{
    ...(values['gap-ms']!==undefined && {gapMs:Number(values['gap-ms'])}),
    ...(values.limit!==undefined && {limit:Number(values.limit)}),
  });
  console.log(JSON.stringify(report,null,2));
}
