// Run on extracted stock levels only. No process or game connection.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {review,regions,sameSurvey} from './catalog.mjs';
import {terrain} from './terrain.mjs';
import {shell} from './shell.mjs';
import {coverage} from './coverage.mjs';
import {spawn} from './spawn.mjs';
import assert from 'node:assert/strict';

const [levels,spawnFile,spaces,...names]=process.argv.slice(2);
const {homes,businesses}=review(names.length?names:regions);
const rooms=JSON.parse(readFileSync(spaces,'utf8'));
assert(sameSurvey(rooms),'Site review requires the stock 315-space survey');
const world=spawn(spawnFile), sites=Object.entries({...homes,...businesses});
const shift=(p,h)=>[p[0],p[1]+h,p[2]];
const dist=(p,q)=>Math.hypot(...p.map((n,i)=>n-q[i]));
const rad=a=>a*Math.PI/180;
function inside(p,r) {
  return p.every((x,j)=>x>=r.low[j] && x<=r.high[j]) &&
    (!r.zones || r.zones.some(([x,z,angle,w,h])=>{
      const c=Math.cos(rad(angle)),s=Math.sin(rad(angle)),a=p[0]-x,b=p[2]-z;
      return Math.abs(a*c+b*s)<=w && Math.abs(b*c-a*s)<=h;
    }));
}
function overlaps(p,[kind,x,y,z,heading,bank]) {
  const c=Math.cos(rad(heading)),s=Math.sin(rad(heading)),u=(p[0]-x)*c+(p[2]-z)*s,v=(p[2]-z)*c-(p[0]-x)*s;
  const spans={door:[-1.3,0,0,2.45],shutter:[-.69,.69,.026,1.736],patch:[-1.617,-.019,.136,2.201],beam:[0,3.012,0,.269]};
  if(kind==='cladding'){
    return Math.abs(v)<2.7 && Math.abs(u)<(bank ? .33 : 1) && (bank ? p[1]<y+.8 && p[1]+1.75>y-.8 : p[1]<y+.1 && p[1]+1.75>y-.1);
  }
  const [l,r,b,t]=spans[kind];
  return u>=l-.25 && u<=r+.25 && Math.abs(v)<.34 && p[1]<y+t && p[1]+1.75>y+b;
}
const issues=[];
for(const [map,rows] of Object.entries(Object.groupBy(sites,([,s])=>s.map))){
  const dir=join(levels,map), nav=terrain(dir);
  for(const [id,r] of rows) {
    const warn=msg=>issues.push(id+' '+msg);
    const geometry=shell(dir,r.low,r.high);
    if(rooms[r.index]?.map!==map) warn('incorrect review map');
    for(const key of r.locker?['entry','outside','locker']:['entry','outside']){
      const p=r[key];
      if(!nav.ground(p,.57)) warn(key+' off grid '+nav.ground(p,2));
      if(inside(p,r)!==(key!=='outside')) warn(key+' boundary');
      if(!geometry.blocked(shift(p,.24),shift(p,-.32))) warn(key+' floor');
      if(geometry.blocked(shift(p,.25),shift(p,1.76))) warn(key+' headroom');
      if(r.repairs?.some(row=>overlaps(p,row))) warn(key+' intersects repair');
      for(const [other,t] of rows) if(id!==other && inside(p,t)) warn(key+' overlaps '+other);
    }
    if(!nav.route(r.entry,r.outside,16)) warn('no walk route through entrance');
    if(r.locker){
      const walls=coverage(geometry,r);
      for(const w of walls) if(w.width>.1) warn(w.wall+' remaining opening '+w.width+' m at '+w.where);
      console.log(id,'widest residual wall sample (m)',Math.max(...walls.map(w=>w.width)));
      for(const p of [r.entry,r.locker]){
        const height=nav.ceiling(p);
        if(!Number.isFinite(height) || height<1.76) warn('missing roof or low ceiling');
      }
      if(!nav.route(r.entry,r.locker,18)) warn('no route to locker');
      if(dist(r.entry,r.door)>2.2 || dist(r.outside,r.door)>2.2) warn('door prompt range');
      if(!r.repairs.some(([k,x,y,z,a])=>k==='door' && Math.hypot(x-.65*Math.cos(rad(a))-r.door[0],z-.65*Math.sin(rad(a))-r.door[2])<.5)) warn('door offset');
      if(geometry.blocked(shift(r.entry,1.1),shift(r.outside,1.1))) warn('entry line obstructed');
    }else{
      if(geometry.blocked(shift(r.outside,1.5),shift(r.entry,1.5))) warn('customer sight line');
      const staff=nav.ground(r.entry,.65);
      if(!staff || !inside(staff,r)) warn('clerk stands outside');
      if(dist(r.counter,r.outside)>2.5 || inside(r.counter,r)) warn('counter access');
    }
    const jobs=world.paths.filter(p=>p.map===map && !p.name.includes('look') && p.points.some(point=>inside(point,r)));
    const important=world.objects.filter(o=>o.map===map && /inventory_box|secret|stash|treasure|campfire|level_changer|sleep|zone_mine|_trader|animpoint/.test(o.section+' '+o.name) && inside(o.pos,r));
    for(const p of [...jobs,...important]) warn('shared use '+p.name);
    console.log(id,'ceiling at entry / locker',...[r.entry,r.locker].filter(Boolean).map(p=>nav.ceiling(p)?.toFixed(2)));
  }
}
if(issues.length) {console.error(issues.join('\n'));process.exitCode=1;}
else console.log('PASS '+sites.length+' sites, physical clearance, navigation and shared access');
