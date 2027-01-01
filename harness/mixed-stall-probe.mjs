import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename,dirname,join,relative,resolve,sep } from 'node:path';
import { PerformanceObserver,performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const harness = dirname(fileURLToPath(import.meta.url));
const scratch = join(dirname(harness),'.local','temp98');
const options = Object.freeze({ operationMs:8,timerMs:25,delayMs:20,heartbeatMs:2000 });
const runPattern = /^playtest-\d{10,16}$/;
const mailboxPattern = /^(?:clock-(?:sample|target|mode)|worker-(?:epoch|level|error|saved|snapshot-saved)|squad-(?:epoch|enroll)|population-out|snapshot|commands|quit|targets|attacks|target-status|duel-(?:watch|sample)|inventory|results)\.txt(?:\.tmp)?$/;
const wall = (now=performance.now()) => performance.timeOrigin+now;

export function startMixedStallProbe({ directory,role }) {
  const { DatabaseSync,StatementSync }=process.getBuiltinModule('node:sqlite');
  const output = fs.createWriteStream(join(directory,`node-${process.pid}.ndjson`),{ flags:'wx',mode:0o600 });
  const undo = [];
  const reports = new Map();
  const mailboxFds = new Set();
  let dropped=0,disabled=false,waterlogged=false,depth=0,timer;

  output.on('drain',() => { waterlogged=false; });
  output.on('error',error => {
    disabled=true;
    // No path, payload or application error is recorded in probe output.
    process.emitWarning('Mixed stall probe stopped writing ('+(error.code ?? 'write-error')+')');
  });

  function record(type,fields) {
    if (disabled) return;
    if (waterlogged) { dropped++; return; }
    const line=JSON.stringify({ v:1,type,...fields,...(dropped && { dropped }) })+'\n';
    dropped=0;
    if (!output.write(line)) waterlogged=true;
  }

  function patch(target,key,wrap) {
    const original=target[key];
    target[key]=wrap(original);
    undo.push(() => { target[key]=original; });
  }

  function span(source,operation,start,end,detail) {
    if (end-start>=options.operationMs)
      record('span',{ source,operation,fromMs:wall(start),toMs:wall(end),...(detail && { detail }) });
  }

  function pathKind(arg) {
    if (reports.has(arg)) return 'soak-report';
    if (mailboxFds.has(arg)) return 'native-mailbox';
    if (typeof arg!=='string') return 'other-file';
    const name=basename(arg).toLowerCase();
    if (mailboxPattern.test(name) || /^(?:crowd-render|replicas|scene|state|actor|peer-bones)\.txt(?:\.tmp)?$/.test(name))
      return 'native-mailbox';
    if (/\.(?:scop|scoc)$/.test(name) || /^\.?zonem-l\d{2}_.+\.json(?:\.tmp)?$/.test(name)) return 'native-save-file';
    return 'other-file';
  }

  function instrument(target,source,keys) {
    for (const key of keys) patch(target,key,original => function (...args) {
      if (depth || disabled) return Reflect.apply(original,this,args);
      depth++;
      const start=performance.now();
      try { return Reflect.apply(original,this,args); }
      finally {
        const end=performance.now();
        depth--;
        if (end-start>=options.operationMs) span(source,key,start,end,source==='fs' ? pathKind(args[0]) : undefined);
      }
    });
  }

  patch(fs,'openSync',original => function (file,...args) {
    const start=performance.now();
    try {
      const fd=Reflect.apply(original,this,[file,...args]);
      if (pathKind(file)==='native-mailbox') mailboxFds.add(fd);
      if (role==='reporter' && args[0]==='wx' && typeof file==='string' && basename(file)==='mixed-soak.ndjson') {
        const run=basename(dirname(file));
        if (runPattern.test(run)) reports.set(fd,run);
      }
      return fd;
    } finally {
      if (!depth) { const end=performance.now(); if (end-start>=options.operationMs) span('fs','openSync',start,end,pathKind(file)); }
    }
  });
  patch(fs,'closeSync',original => function (fd,...args) {
    try { return Reflect.apply(original,this,[fd,...args]); }
    finally { reports.delete(fd); mailboxFds.delete(fd); }
  });
  instrument(fs,'fs',['readFileSync','writeFileSync','readSync','writeSync','renameSync','statSync','lstatSync','unlinkSync',
    'readdirSync','mkdirSync','copyFileSync','rmSync','accessSync','existsSync','fsyncSync','fdatasyncSync']);
  patch(fs,'writeFileSync',timed => function (file,data,...args) {
    const run=reports.get(file);
    if (run && typeof data==='string') {
      // The first fields are emitted before nested per-player data. No payload
      // or filesystem path is copied into the probe's report.
      const match=/^\{"v":1,"type":"[a-z-]+","phase":"[a-z-]+","elapsedMs":(\d+(?:\.\d+)?)[,}]/.exec(data.slice(0,192));
      if (match) record('anchor',{ run,elapsedMs:Number(match[1]),atMs:wall() });
    }
    return Reflect.apply(timed,this,[file,data,...args]);
  });
  instrument(DatabaseSync.prototype,'sqlite',['open','close','exec','prepare']);
  instrument(StatementSync.prototype,'sqlite',['all','get','run']);
  syncBuiltinESMExports();

  const atMs=wall();
  record('start',{ role,pid:process.pid,parentPid:process.ppid,atMs,wallOffsetMs:Date.now()-atMs,options });
  const observer=new PerformanceObserver(list => {
    for (const entry of list.getEntries()) span('runtime','gc',entry.startTime,entry.startTime+entry.duration);
  });
  observer.observe({ entryTypes:['gc'] });
  let previous=performance.now(),cpu=process.threadCpuUsage(),nextHeartbeat=previous+options.heartbeatMs;
  function pulse() {
    if (disabled) return;
    const now=performance.now();
    const currentCpu=process.threadCpuUsage();
    const late=now-previous-options.timerMs;
    if (late>=options.delayMs) record('delay',{ fromMs:wall(previous+options.timerMs),toMs:wall(now),
      intervalMs:now-previous,threadCpuMs:(currentCpu.user+currentCpu.system-cpu.user-cpu.system)/1000 });
    if (now>=nextHeartbeat) {
      record('heartbeat',{ atMs:wall(now),wallOffsetMs:Date.now()-wall(now) });
      nextHeartbeat=now+options.heartbeatMs;
    }
    previous=performance.now();
    cpu=process.threadCpuUsage();
    timer=setTimeout(pulse,options.timerMs).unref();
  }
  pulse();

  return async function stop() {
    observer.disconnect();
    clearTimeout(timer);
    for (const restore of undo.reverse()) restore();
    syncBuiltinESMExports();
    record('stop',{ atMs:wall(),droppedAtStop:dropped });
    disabled=true;
    if (!output.closed) await new Promise(done => output.once('close',done).end());
  };
}

const requested=process.env.ZONEM_MIXED_STALL_PROBE;
const entry=process.argv[1] && resolve(process.argv[1]);
const role=entry===join(harness,'playtest.mjs') ? 'reporter' :
  entry===join(harness,'mixed-hard-stop.mjs') && process.argv[2]==='--controller' ? 'controller' : undefined;
if (requested && role) {
  const directory=resolve(requested);
  const leaf=relative(scratch,directory);
  if (!/^stall-probe-[a-z0-9_-]{1,55}$/i.test(leaf) || leaf.includes(sep) ||
      fs.realpathSync(scratch)!==scratch || fs.realpathSync(directory)!==directory || !fs.lstatSync(directory).isDirectory())
    throw Error('Use a physical .local/temp98/stall-probe-* directory for the private probe');
  if (typeof process.threadCpuUsage!=='function') throw Error('The mixed stall probe requires process.threadCpuUsage');
  const stop=startMixedStallProbe({ directory,role });
  process.once('beforeExit',() => { void stop(); });
}
