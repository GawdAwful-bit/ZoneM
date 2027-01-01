import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename,dirname,join,relative,resolve,sep } from 'node:path';
import { PerformanceObserver,performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { classifyStallFile,fileErrors,stallFileCaller } from './mixed-stall-files.mjs';

const harness = dirname(fileURLToPath(import.meta.url));
const scratch = join(dirname(harness),'.local','temp98');
const options = Object.freeze({ operationMs:8,timerMs:25,delayMs:20,heartbeatMs:2000 });
const runPattern = /^playtest-\d{10,16}$/;
const wall = (now=performance.now()) => performance.timeOrigin+now;

export function startMixedStallProbe({ directory,role }) {
  const { DatabaseSync,StatementSync }=process.getBuiltinModule('node:sqlite');
  const output = fs.createWriteStream(join(directory,`node-${process.pid}.ndjson`),{ flags:'wx',mode:0o600 });
  const undo = [];
  const reports = new Map();
  const files = new Map();
  let dropped=0,disabled=false,waterlogged=false,depth=0,timer,flushedWrite;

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

  function span(source,operation,start,end,fields) {
    if (end-start>=options.operationMs)
      record('span',{ source,operation,fromMs:wall(start),toMs:wall(end),...fields });
  }

  function fileKind(arg) {
    if (reports.has(arg)) return { detail: 'soak-report' };
    return files.get(arg) ?? classifyStallFile(arg);
  }

  const errorKind=error=>fileErrors.has(error?.code) ? error.code : 'error';

  function fileSpan(operation,start,end,kind,error,write) {
    if (end-start<options.operationMs || disabled) return;
    let caller;
    try { caller=stallFileCaller(new Error().stack); } catch { /* Stack formatting is optional. */ }
    span('fs',operation,start,end,{ ...kind,...(caller && { caller }),...(error && { error }),
      ...(write?.syncMs>0 && { syncMs:write.syncMs }) });
  }

  function instrument(target,source,keys) {
    for (const key of keys) patch(target,key,original => function (...args) {
      if (depth || disabled) {
        if (!disabled && source==='fs' && flushedWrite && (key==='fsyncSync' || key==='fdatasyncSync')) {
          const start=performance.now();
          try { return Reflect.apply(original,this,args); }
          finally { flushedWrite.syncMs+=performance.now()-start; }
        }
        return Reflect.apply(original,this,args);
      }
      depth++;
      const write=source==='fs' && key==='writeFileSync' ? { syncMs:0 } : undefined;
      flushedWrite=write;
      const start=performance.now();
      let failure;
      try { return Reflect.apply(original,this,args); }
      catch (error) { if (source==='fs') failure=errorKind(error); throw error; }
      finally {
        const end=performance.now();
        flushedWrite=undefined;
        depth--;
        if (end-start>=options.operationMs) {
          if (source==='fs') fileSpan(key,start,end,fileKind(args[0]),failure,write);
          else span(source,key,start,end);
        }
      }
    });
  }

  patch(fs,'openSync',original => function (file,...args) {
    const start=performance.now();
    let failure;
    try {
      const fd=Reflect.apply(original,this,[file,...args]);
      const kind=fileKind(file);
      files.delete(fd);
      if (kind.detail!=='other-file' || kind.artifact) files.set(fd,kind);
      if (role==='reporter' && args[0]==='wx' && typeof file==='string' && basename(file)==='mixed-soak.ndjson') {
        const run=basename(dirname(file));
        if (runPattern.test(run)) reports.set(fd,run);
      }
      return fd;
    } catch (error) {
      failure=errorKind(error);
      throw error;
    } finally {
      const end=performance.now();
      if (!depth && end-start>=options.operationMs) fileSpan('openSync',start,end,fileKind(file),failure);
    }
  });
  patch(fs,'closeSync',original => function (fd,...args) {
    const start=performance.now();
    let failure;
    try { return Reflect.apply(original,this,[fd,...args]); }
    catch (error) { failure=errorKind(error); throw error; }
    finally {
      const end=performance.now();
      if (!depth && end-start>=options.operationMs) fileSpan('closeSync',start,end,fileKind(fd),failure);
      reports.delete(fd);
      files.delete(fd);
    }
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
