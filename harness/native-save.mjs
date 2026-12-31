// A disposable host-only test. Never opens an existing worker for writing.
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const [game,destination] = process.argv.slice(2);
if(!game || !destination) throw Error('Supply a source Game and a new disposable worker path');
const root=provisionWorker(game,destination);
async function world(run) {
  const host=await startWorker(root,{persist:true});
  const path=file=>join(host.dir,file);
  const read=file=>existsSync(path(file)) ? readFileSync(path(file),'utf8') : '';
  async function wait(fn,ms=80000) {
    const until=Date.now()+ms;
    while(Date.now()<until) {
      if(host.child.exitCode!==null) throw Error('Host stopped unexpectedly');
      if(read('worker-error.txt'))throw Error(read('worker-error.txt'));
      const frame=read('population-out.txt');
      if(frame.endsWith('\nEND\n')) {
        const rows=frame.trim().split('\n').slice(1,-1).map(l=>{
          const [,id,x,y,z,yaw,hp,kind,section]=l.split(' ');
          return {id,section,kind,hp:+hp};
        });
        const result=fn(rows);
        if(result) return result;
      }
      await delay(100);
    }
    throw Error('Timed out waiting for native entity');
  }
  try {
    return await run(wait,async(seq,id)=>{
      writeFileSync(path('commands.txt'),seq+' hit '+id+' wpn_pm 0 0 1\n');
      await wait(()=>read('results.txt').startsWith(seq+' '),4000);
    });
  } finally { await host.stop(); }
}
const dead=await world(async(wait,hit)=>{
  let target=await wait(rows=>rows.find(r=>r.section.startsWith('sim_default_stalker_') && r.hp===1));
  console.log('Stock target',target);
  for(let n=1;n<=15 && target.hp>0;n++) {
    await hit(n,target.id);
    await delay(400);
    target=await wait(rows=>rows.find(r=>r.id===target.id),4000);
  }
  assert.equal(target.hp,0);
  console.log('Saving native corpse',target);
  return target;
});
const restored=await world(wait=>wait(rows=>rows.find(r=>r.id===dead.id)));
assert.deepEqual(restored,dead);
console.log('PASS native worker saved and restored the same dead stalker',restored.id);
