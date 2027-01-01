import assert from 'node:assert/strict';
import { constants,copyFileSync,lstatSync,readdirSync,readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname,join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { provisionWorker as provision,startWorker as nativeStart } from '../dedicated/worker.mjs';

const saveHarness = new URL('./native-save.mjs',import.meta.url).href;
const nativeWorker = new URL('../dedicated/worker.mjs',import.meta.url).href;
const lease = process.env.ZM_FOOTPRINT_LEASE;
const [source,destination,mode] = process.argv.slice(2);
let current,canceled=false,boots=0;

function send(kind,detail={}) {
  if (process.connected) process.send({ kind,lease,...detail },()=>{});
}

function logs(root) {
  const dir=join(root,'appdata','logs');
  if (!lstatSync(dir,{ throwIfNoEntry:false })?.isDirectory()) return {};
  return Object.fromEntries(readdirSync(dir).filter((name)=>/^[A-Za-z0-9_.-]+\.log$/i.test(name)).map((name)=>{
    const file=join(dir,name);
    const stat=lstatSync(file);
    if (!stat.isFile()) throw Error('Unexpected private engine log entry');
    return [name,{ file,size:stat.size,identity:[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':') }];
  }));
}

function archiveLog(active) {
  const candidates=Object.entries(logs(active.root)).filter(([name,log])=>
    log.size>0 && log.identity!==active.before[name]?.identity);
  if (candidates.length!==1 || candidates[0][1].size>32*1024*1024)
    throw Error('Expected one changed and closed engine log for each native worker boot');
  const path=join(dirname(active.root),active.boot===1 ? 'fresh.log' : 'restore.log');
  copyFileSync(candidates[0][1].file,path,constants.COPYFILE_EXCL);
  return path;
}

function stop(active) {
  return active.stopping ??= (async()=>{
    send('phase',{ boot:active.boot,phase:'shutdown' });
    try {
      await active.worker.stop();
      const log=archiveLog(active);
      send('boot-closed',{ boot:active.boot,log });
    } finally {
      if (current===active) current=undefined;
    }
  })();
}

export function provisionWorker(game,target) {
  assert(game===source && target===destination && !canceled,'Unexpected native-save staging request');
  return provision(game,target);
}

export async function startWorker(root,options) {
  // Process a cancellation queued while the stock harness was provisioning.
  await new Promise(done=>setImmediate(done));
  assert(!current && !canceled && root===destination && options.persist===true && boots<2,
    'Unexpected native-save worker request');
  const active={ root,boot:++boots,before:logs(root) };
  current=active;
  send('boot-attempt',{ boot:active.boot });
  try {
    const notBefore=Date.now();
    const worker=active.worker=await nativeStart(root,options);
    const epoch=readFileSync(join(worker.dir,'worker-epoch.txt'),'utf8').trim();
    send('boot',{ boot:active.boot,pid:worker.child.pid,epoch,notBefore });
    worker.child.once('close',(code,signal)=>send('boot-exit',{ boot:active.boot,code,signal }));
    if (canceled) {
      await stop(active);
      throw Error('Private worker footprint operation canceled');
    }
    return { ...worker,stop:()=>stop(active) };
  } catch (error) {
    try { if (current===active && active.worker) await stop(active); }
    finally { if (current===active) current=undefined; }
    throw error;
  }
}

if (!process.connected || !/^[a-f0-9]{32}$/.test(lease ?? '') || !process.argv[1] ||
    pathToFileURL(resolve(process.argv[1])).href!==saveHarness || mode!=='--combat' ||
    !source || !destination || process.argv.length!==5) throw Error('Expected the owned native-save combat child');

registerHooks({
  resolve(specifier,context,next) {
    const result=next(specifier,context);
    if (context.parentURL===saveHarness && result.url===nativeWorker) return { url:import.meta.url,shortCircuit:true };
    return result;
  },
});
send('observer-ready');
const log=console.log;
console.log=(...args)=>{
  if (args[0]==='Stock target' && current?.boot===1) send('phase',{ boot:1,phase:'combat' });
  if (args[0]==='PASS native worker saved and restored the same dead stalker') send('restored',{ id:args[1] });
  log(...args);
};
function cancel() {
  canceled=true;
  if (current?.worker) void stop(current).catch(error=>send('cleanup-error',{ message:error.message }));
}
process.on('message',(msg)=>{ if (msg?.kind==='cancel' && msg.lease===lease) cancel(); });
process.once('disconnect',cancel);
// Let normal completion exit even if the parent is waiting on the IPC result.
process.channel?.unref();
