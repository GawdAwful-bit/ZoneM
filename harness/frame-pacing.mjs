import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function stagePacing(root) {
  const scripts=join(realpathSync(root),'gamedata','scripts');
  if(realpathSync(scripts)!==scripts) throw Error('Unexpected script directory');
  const path=join(scripts,'zonem_frame_pacing.script');
  const bytes=readFileSync(new URL('./frame-pacing.script',import.meta.url));
  writeFileSync(path,bytes,{flag:'wx'});
  return () => {
    if(!lstatSync(path).isFile() || !readFileSync(path).equals(bytes)) throw Error('Pacing observer changed');
    unlinkSync(path);
  };
}

// Lines are ASCII. A client buffers up to sixty frames before appending.
// Discard one entire batch after the second welcome, including an in-flight write.
export function afterStartup(text,offset) {
  if(!Number.isSafeInteger(offset) || offset<0 || offset>text.length) throw Error('Invalid pacing offset');
  const tail=text.slice(offset);
  let count=0;
  for(const frame of tail.matchAll(/^f \d+$/gm)) if(++count===61) return tail.slice(frame.index);
  throw Error('Insufficient frames after both clients joined');
}

const percentile=(a,p)=>a.length ? a[Math.ceil(p*a.length)-1] : null;
export function pacingReport(text) {
  let time,seq=0;
  const frames=[], tracks=new Map(), gaps=[];
  const stats={movingMs:0,stillMs:0,longestHoldMs:0,segments:0};
  const ids=new Set();
  for(const line of text.trim().split('\n')) {
    const fields=line.split(' ');
    if(fields.length===2 && fields[0]==='f') {
      const now=Number(fields[1]);
      if(!Number.isSafeInteger(now) || now<0) throw Error('Invalid engine time');
      if(now>time) frames.push(now-time);
      if(now<time) tracks.clear();
      time=now;
      seq++;
      continue;
    }
    const [id,kind,...raw]=fields, [x,z,px,pz]=raw.map(Number);
    if(time===undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !['s','m'].includes(kind)
        || raw.length!==4 || raw.some(n=>!n || !Number.isFinite(Number(n)))) throw Error('Invalid motion sample');
    const prev=tracks.get(id);
    if(prev?.seq===seq) throw Error('Duplicate motion sample');
    if(!prev || prev.seq!==seq-1 || time-prev.time>650) {
      tracks.set(id,{seq,time,x,z,px,pz,start:time,hold:0,longest:0,still:0,moving:false});
      continue;
    }
    if(Math.hypot(px-prev.px,pz-prev.pz)<0.0001) {
      prev.still+=time-prev.time;
      prev.hold+=time-prev.time;
      prev.longest=Math.max(prev.hold,prev.longest);
    } else prev.hold=0;
    if(x!==prev.x || z!==prev.z) {
      const elapsed=time-prev.start;
      const speed=1000*Math.hypot(x-prev.x,z-prev.z)/elapsed;
      // Exclude start, stop, teleport, and missing samples. Only assess
      // intervals bounded by consecutive walking or running target updates.
      const moving=elapsed>=40 && elapsed<=650 && speed>=0.35 && speed<=12;
      if(moving && prev.moving) {
        ids.add(id);
        stats.segments++;
        stats.movingMs+=elapsed;
        stats.stillMs+=prev.still;
        stats.longestHoldMs=Math.max(stats.longestHoldMs,prev.longest);
        gaps.push(elapsed);
      }
      Object.assign(prev,{x,z,start:time,moving,still:0,longest:0,hold:0});
    }
    Object.assign(prev,{time,seq,px,pz});
  }
  frames.sort((a,b)=>a-b);
  gaps.sort((a,b)=>a-b);
  return {...stats,actors:ids.size,frames:frames.length,frameMedianMs:percentile(frames,.5),
    frameP95Ms:percentile(frames,.95),frameMaxMs:frames.at(-1)??null,
    targetMedianMs:percentile(gaps,.5),targetP95Ms:percentile(gaps,.95)};
}
