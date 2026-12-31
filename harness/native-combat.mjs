import {provisionWorker,startWorker} from '../dedicated/worker.mjs';
import {connectSimulation} from '../src/simulation.mjs';
import {readFileSync,existsSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
const {values:{game,output,enemy}}=parseArgs({options:{
  game:{type:'string'},output:{type:'string'},enemy:{type:'string',default:'dog'}
}});
if (!game || !output || !['dog','bandit'].includes(enemy))
  throw Error('Use --game SOURCE --output NEW_FOLDER --enemy dog|bandit');
const level='l01_escape',root=provisionWorker(game,output);
const host=await startWorker(root);
const link=connectSimulation(host.dir,level,{npcCombat:true});
const read=file=>existsSync(join(host.dir,file))?readFileSync(join(host.dir,file),'utf8'):'';
let target,near,last,until=Date.now()+100000,started,done,hitAt=0;
try {
  while(Date.now()<until) {
    await sleep(120);
    if(host.child.exitCode!==null) throw Error('Worker exited');
    if(read('worker-error.txt')) throw Error(read('worker-error.txt'));
    const frame=read('population-out.txt');
    if(!frame.endsWith('\nEND\n')) continue;
    const rows=frame.split('\n').filter(r=>r.startsWith('n ')).map(r=>{
      const [,id,x,y,z,yaw,hp,kind,section,model,focus,events]=r.split(' ');
      return {id,x:+x,y:+y,z:+z,yaw:+yaw,hp:+hp,kind,section,focus,events};
    });
    let row=rows.find(r=>r.id===target && r.hp>0);
    if(!row) {
      row=rows.find(r=>r.hp>0.9 && (enemy==='dog'?r.section.startsWith('dog_'):r.section.includes('bandit')));
      if(!row) continue;
      if(!started){started=true;until=Date.now()+45000}
      target=row.id;
      console.log('native target',row);
      near=undefined;
    }
    const now=performance.now();
    const range=enemy==='dog'?2:6;
    if(!near || Math.hypot(near.x-row.x,near.z-row.z)>range+5) {
      near={id:'alpha',level,x:row.x-Math.sin(row.yaw)*range,y:row.y,z:row.z+Math.cos(row.yaw)*range};
      hitAt=now+1000;
    }
    const dx=row.x-near.x,dz=row.z-near.z,dy=row.y+(enemy==='dog'?0.5:1.25)-near.y-1.5;
    near.yaw=Math.atan2(-dx,dz);
    const strikes=link.defend(near,now,false);
    if(strikes.length) {
      const s=strikes[0],attacker=rows.find(r=>r.id.startsWith('e'+s.source+'_'));
      console.log('confirmed',s,attacker);
      if(attacker && (enemy==='dog'?attacker.section.startsWith('dog_'):attacker.section.includes('bandit') && s.type===1)) {
        done=true;break;
      }
      link.defend(near,now,false,strikes.at(-1).seq);
    }
    const diagnostic=[read('target-status.txt').trim().split(' ').slice(1,3).join(' '),read('results.txt').trim(),row.events,row.focus].join('/');
    if(diagnostic!==last) console.log('target ready/result/events/AI',diagnostic);
    last=diagnostic;
    if(now>=hitAt && row.hp>0.86 && Math.hypot(dx,dz)>1) {
      const d=Math.hypot(dx,dy,dz);
      link.shoot(near,{id:'wpn_pm',ray:[near.x,near.y+1.5,near.z,dx/d,dy/d,dz/d]},now);
      hitAt=now+4500;
    }
  }
  if(!done) throw Error('No matching native attack');
} finally {link.close();await host.stop()}
