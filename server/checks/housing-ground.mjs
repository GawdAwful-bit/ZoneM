// Optional. Local, extracted Anomaly Cordon navigation and collision only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const terrain = process.argv[2];
if (!terrain) throw Error("Pass a directory containing l01_escape level.ai and level.cform");
const source = readFileSync(new URL("../../modules/packages/zm_housing/gamedata/scripts/zm_properties.script",import.meta.url),"utf8");
const first = source.split("rookie_west = {")[1];
const read = name => first.split(name+" = {")[1].split("}")[0].split(",").map(Number);
const ai=readFileSync(join(terrain,"level.ai")), mesh=readFileSync(join(terrain,"level.cform"));
assert.equal(ai.readUInt32LE(0),10);
const cell=ai.readFloatLE(8), x0=ai.readFloatLE(16), y0=ai.readFloatLE(20), z0=ai.readFloatLE(24);
const width=Math.round((ai.readFloatLE(36)-z0)/cell)+1;
const points=["entry","outside","locker","door"].map(name=>({name,pos:read(name),error:Infinity}));
for(let offset=56;offset<ai.length;offset+=23){
  const i=ai.readUIntLE(offset+18,3);
  const x=x0+Math.floor(i/width)*cell,z=z0+(i%width)*cell;
  const y=y0+ai.readFloatLE(12)*ai.readUInt16LE(offset+21)/65535;
  for(const p of points){
    const [a,b,c]=p.pos;
    p.error=Math.min(p.error,Math.hypot(a-x,b-y,c-z));
  }
}
for(const p of points) assert(p.error<0.32,p.name+" missing navigable ground, distance "+p.error);
// Cross-section through the configured door at torso height. The walk from outside to
// inside must be clear, with a wall on either side of the opening.
const [ex,ey,ez]=read("entry"), [ox,,oz]=read("outside");
assert.equal(ez,oz);
const Y=ey+1.1;
const cuts=[ez,ez-0.85,ez+0.85].map(z=>({z,hits:0}));
const vertex=i=>[0,4,8].map(d=>mesh.readFloatLE(36+12*i+d));
const start=36+12*mesh.readUInt32LE(4);
assert.equal(mesh.length,start+16*mesh.readUInt32LE(8));
for(let offset=start;offset<mesh.length;offset+=16){
  const vertices=[0,4,8].map(d=>vertex(mesh.readUInt32LE(offset+d)));
  if(vertices.every(v=>v[0]<ox)||vertices.every(v=>v[0]>ex)) continue;
  const intersections=[];
  for(let j=0;j<3;j++){
    const a=vertices[j], b=vertices[(j+1)%3];
    if((a[1]<Y)!=(b[1]<Y)) intersections.push([0,2].map(d=>a[d]+(b[d]-a[d])*(Y-a[1])/(b[1]-a[1])));
  }
  if(intersections.length!==2) continue;
  const [[x1,z1],[x2,z2]]=intersections;
  for(const c of cuts){
    if((z1<c.z)===(z2<c.z))continue;
    const x=x1+(x2-x1)*(c.z-z1)/(z2-z1);
    if(x>ox && x<ex)c.hits++;
  }
}
assert(cuts[0].hits===0 && cuts[1].hits && cuts[2].hits,JSON.stringify(cuts));
console.log("PASS Rookie Village entrance, exit and locker ground, clear doorway and adjacent walls");
