// Measure the four outside wall planes against the configured stock collision boxes.
// The fixed panels use right-angle X-Ray setXYZ transforms. This checks fit, not physics.
import {readFileSync} from 'node:fs';
import {shell} from './shell.mjs';
import assert from 'node:assert/strict';
const dir=process.argv[2];
if(!dir) throw Error('Pass an extracted l01_escape level directory');
const root=new URL('../../modules/packages/zm_housing/gamedata/',import.meta.url);
const script=readFileSync(new URL('scripts/zm_properties.script',root),'utf8');
const config=readFileSync(new URL('configs/mod_system_zm_housing.ltx',root),'utf8');
const panels=Array.from(script.split("rookie_west = {")[1].split("repairs = {")[1].split(/\n\s*}/)[0]
  .matchAll(/\{"(\w+)",([^}]+)}/g),m=>{
    const [x,y,z,heading,bank]=m[2].split(',').map(Number);
    const kind=m[1];
    assert(config.includes('[zm_home_'+kind+']:physic_object'));
    if(kind==='door'){
      assert.equal(heading,90);
      return [0,x,z-1.30,z,y,y+2.45];
    }
    if(kind==='cladding' && bank===0) return null; // Roof panels are checked in security.mjs.
    if(kind==='cladding'){
      assert.equal(heading,-90);assert.equal(bank,-90);
      return [2,z,x-2.471,x+2.450,y-.776,y+.742];
    }
    if(kind==='beam') return heading===90 ? [0,x,z,z+3.012,y,y+.269] : [2,z,x,x+3.012,y,y+.269];
    if(kind==='patch') return [0,x,z-1.617,z-.019,y+.136,y+2.201];
    assert.equal(kind,'shutter');
    const p=heading===0?x:z;
    return [heading===0?2:0,heading===0?z:x,p-.69,p+.69,y+.026,y+1.736];
  }).filter(Boolean);
const model=shell(dir,[-206,-20.5,-166],[-195,-17,-156]);
const walls=[[0,-205.9,-166,-156],[0,-195.3,-166,-156],[2,-166.15,-205.8,-195.4],[2,-156,-205.8,-195.4]];
for(const [axis,at,from,to] of walls) {
  const bottom=-19.9,top=-17.5,step=.025;
  const rows=model.wall({axis,at,from,to,bottom,top},step).reverse();
  let before=0, after=0, worst=0,where;
  for(const [j,row] of rows.entries()){
    let span=0;
    const y=bottom+(j+.5)*step;
    for(let i=0;i<row.length;i++){
      const t=from+(i+.5)*step;
      const gap=row[i]==='.';
      if(gap) before++;
      const open=gap && !panels.some(([a,p,l,h,b,u])=>a===axis && Math.abs(p-at)<.5 && t>=l && t<=h && y>=b && y<=u);
      if(open) { after++; span++; } else span=0;
      if(span>worst){ worst=span; where=[+y.toFixed(3),+t.toFixed(3)]; }
    }
  }
  console.log({at,before,after,worst:worst*step,where});
  assert(before>0 && after===0,'Uncovered sample on wall '+at);
}
