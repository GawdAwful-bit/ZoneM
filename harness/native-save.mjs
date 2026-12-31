// A disposable host-only test. Never opens an existing worker for writing.
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const [game,destination,mode] = process.argv.slice(2);
if(!game || !destination) throw Error('Supply a source Game and a new disposable worker path');
const live=mode==='--live';
const combat=mode==='--combat' || live;
let interrupted=false;
let standIn;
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
          return {id,section,kind,hp:+hp,x:+x,y:+y,z:+z};
        });
        const result=fn(rows);
        if(result) return result;
      }
      await delay(100);
    }
    throw Error('Timed out waiting for native entity');
  }
  let timer;
  try {
    if(combat && !standIn){
      const near=await wait(rows=>rows.find(r=>r.kind==='s' && r.hp>0 && Math.abs(r.x+210)<45 && Math.abs(r.z+150)<55));
      let seq=0;
      timer=setInterval(()=>writeFileSync(path('targets.txt'),[++seq,'a'.repeat(32)+' '+near.x+' '+near.y+' '+near.z,'END',''].join('\n')),180);
      standIn=await wait(()=>read('target-status.txt').match(/^[a]+ (\d+) true /)?.[1],15000);
      console.log('Active proxy before save',standIn);
    }
    const result=await run(wait,async(seq,id)=>{
      writeFileSync(path('commands.txt'),seq+' hit '+id+' wpn_pm 0 0 1\n');
      await wait(()=>read('results.txt').startsWith(seq+' '),4000);
    });
    if(live && !interrupted){
      const first=await host.snapshot();
      assert.equal(host.child.exitCode,null);
      await wait(()=>read('target-status.txt').match(/^[a]+ (\d+) true /)?.[1],15000);
      const second=await host.snapshot();
      assert.notEqual(first.stem,second.stem);
      const manifest=JSON.parse(readFileSync(join(root,'appdata/zonem_saves/zonem-l01_escape.json'),'utf8'));
      assert.equal(manifest.stem,second.stem);
      assert.equal(manifest.previous.stem,first.stem);
      console.log('PASS live generation rotation and proxy recovery');
      interrupted=true;
      clearInterval(timer);
      const closed=new Promise(done=>host.child.once('close',done));
      assert.ok(host.child.kill(),'could not interrupt disposable worker');
      await closed;
      await assert.rejects(host.stop(),/exited before a save/);
      console.log('PASS interrupted private worker before final shutdown save');
    }
    return result;
  } finally { clearInterval(timer); if(host.child.exitCode===null && host.child.signalCode===null)await host.stop(); }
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
const restored=await world(async wait=>{
  const match=await wait(rows=>rows.find(r=>r.id===dead.id));
  if(combat){
    await delay(4500);
    await wait(rows=>{
      assert.ok(!rows.some(row=>row.id.startsWith('e'+standIn+'_') && row.section==='sim_default_stalker_0'));
      return true;
    });
    console.log('PASS no active stand-in in restored population');
  }
  return match;
});
assert.equal(restored.id,dead.id);
assert.equal(restored.section,dead.section);
assert.equal(restored.kind,dead.kind);
assert.equal(restored.hp,0);
console.log('PASS native worker saved and restored the same dead stalker',restored.id);
