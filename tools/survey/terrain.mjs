// Read the Anomaly v10 navigation graph and v4 collision triangles. Keep each
// stacked floor separate, even when the cells share the same X and Z.
import {readFileSync} from "node:fs";
import {join} from "node:path";

const round = n => Math.round(n * 100) / 100;
const dist2 = (a,b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
function check(ok,why){ if(!ok) throw Error(why); }

export function terrain(dir) {
  const a=readFileSync(join(dir,"level.ai")), mesh=readFileSync(join(dir,"level.cform"));
  const n=a.readUInt32LE(4), cell=a.readFloatLE(8), step=a.readFloatLE(12)/65535;
  const x0=a.readFloatLE(16), y0=a.readFloatLE(20), z0=a.readFloatLE(24);
  const w=Math.round((a.readFloatLE(36)-z0)/cell)+1, h=Math.round((a.readFloatLE(28)-x0)/cell)+1;
  check(a.readUInt32LE()===10 && 56+n*23===a.length && cell>0 && w>0 && h>0 && w*h<=0x1000000,"Invalid navigation graph");
  const grid=new Int32Array(w*h).fill(-1), below=new Int32Array(n), key=new Uint32Array(n);
  const height=new Float32Array(n), top=new Float32Array(n).fill(Infinity), edges=new Uint32Array(n*4);
  for(let i=0,o=56;i<n;i++,o+=23) {
    const k=a.readUIntLE(o+18,3);
    check(k<grid.length,"Cell outside level bounds");
    below[i]=grid[k]; grid[k]=i; key[i]=k;
    height[i]=y0+step*a.readUInt16LE(o+21);
    for(let j=0;j<4;j++) edges[4*i+j]=(a.readUInt32LE(o+((23*j)>>3))>>>((23*j)&7))&0x7fffff;
  }
  const pos=i=>[round(x0+Math.floor(key[i]/w)*cell),round(height[i]),round(z0+(key[i]%w)*cell)];
  const nv=mesh.readUInt32LE(4), start=36+nv*12;
  check(mesh.readUInt32LE()===4 && start+mesh.readUInt32LE(8)*16===mesh.length,"Invalid collision mesh");
  const v=new Float32Array(mesh.buffer,mesh.byteOffset+36,nv*3);
  // Rasterize triangle footprints over the sparse navigation graph. Nearest
  // overhead surface also catches cramped spaces below the headroom limit.
  for(let o=start;o<mesh.length;o+=16) {
    const ai=mesh.readUInt32LE(o)*3, bi=mesh.readUInt32LE(o+4)*3, ci=mesh.readUInt32LE(o+8)*3;
    check(Math.max(ai,bi,ci)<v.length,"Bad collision vertex");
    const ax=v[ai],az=v[ai+2],bx=v[bi],bz=v[bi+2],cx=v[ci],cz=v[ci+2];
    const dx=bx-ax,dz=bz-az,ex=cx-ax,ez=cz-az,d=dx*ez-dz*ex;
    if(Math.abs(d)<1e-6) continue;
    const xl=Math.max(0,Math.ceil((Math.min(ax,bx,cx)-x0)/cell-0.0001));
    const xr=Math.min(h-1,Math.floor((Math.max(ax,bx,cx)-x0)/cell+0.0001));
    if(xl>xr) continue;
    const zl=Math.max(0,Math.ceil((Math.min(az,bz,cz)-z0)/cell-0.0001));
    const zr=Math.min(w-1,Math.floor((Math.max(az,bz,cz)-z0)/cell+0.0001));
    for(let x=xl;x<=xr;x++) for(let z=zl;z<=zr;z++) {
      const first=grid[x*w+z];
      if(first===-1) continue;
      const u=((x0+x*cell-ax)*ez-(z0+z*cell-az)*ex)/d;
      const t=((z0+z*cell-az)*dx-(x0+x*cell-ax)*dz)/d;
      if(u<-.0001 || t<-.0001 || u+t>1.0001) continue;
      const y=v[ai+1]+(v[bi+1]-v[ai+1])*u+(v[ci+1]-v[ai+1])*t;
      for(let i=first;i>=0;i=below[i]){
        const clearance=y-height[i];
        if(clearance>0.35 && clearance<top[i]) top[i]=clearance;
      }
    }
  }
  const covered=i=>top[i]>=1.9 && top[i]<=6.5;
  function twoWay(i,k) {
    if(k>=n || Math.abs(height[i]-height[k])>.48) return false;
    for(let d=0;d<4;d++) if(edges[4*k+d]===i) return true;
    return false;
  }
  function nearest(p,limit=1.2) {
    let best=-1, error=limit**2;
    const x=Math.round((p[0]-x0)/cell), z=Math.round((p[2]-z0)/cell), r=Math.ceil(limit/cell);
    for(let u=Math.max(0,x-r);u<=Math.min(h-1,x+r);u++)
      for(let l=Math.max(0,z-r);l<=Math.min(w-1,z+r);l++)
        for(let i=grid[u*w+l];i>=0;i=below[i]) {
          const e=dist2(p,pos(i));
          if(e<error){ best=i; error=e; }
        }
    return best;
  }
  const seen=new Uint8Array(n), rooms=[];
  let patches=0;
  for(let i=0;i<n;i++){
    if(seen[i] || !covered(i)) continue;
    const queue=[i], exits=[];
    let walls=0;
    seen[i]=1;
    for(let j=0;j<queue.length;j++) {
      const k=queue[j];
      for(let d=0;d<4;d++){
        const q=edges[4*k+d];
        if(!twoWay(k,q)){ walls++; continue; }
        if(!covered(q)){
          if(top[q]>6.5) exits.push([k,q]);
          continue;
        }
        if(!seen[q]) { seen[q]=1; queue.push(q); }
      }
    }
    patches++;
    const area=round(queue.length*cell*cell);
    if(area<12 || area>240 || !exits.length || exits.length>16 || walls/(walls+exits.length)<.68) continue;
    const pts=queue.map(pos), axes=[0,1,2].map(d=>pts.map(p=>p[d]));
    const low=axes.map(a=>Math.min(...a)), high=axes.map(a=>Math.max(...a));
    if(high[1]-low[1]>1.4 || Math.min(high[0]-low[0],high[2]-low[2])<2.05) continue;
    const fill=area/((high[0]-low[0]+cell)*(high[2]-low[2]+cell));
    if(fill<.30) continue;
    const openings=exits.map(([a,b])=>[pos(a),pos(b)]);
    const clusters=[];
    for(const edge of openings) {
      const adjacent=clusters.filter(g=>g.some(e=>dist2(e[0],edge[0])<1.15));
      const group=[edge,...adjacent.flat()];
      for(const old of adjacent) clusters.splice(clusters.indexOf(old),1);
      clusters.push(group);
    }
    clusters.sort((a,b)=>a.length-b.length);
    const [entry,outside]=clusters[0][Math.floor(clusters[0].length/2)];
    const center=axes.map(axis=>axis.reduce((a,b)=>a+b,0)/axis.length);
    const interior=pts.reduce((a,b)=>dist2(a,center)<dist2(b,center)?a:b);
    const cuts=clusters.map(g=>g.length);
    const cells=pts.map(p=>[Math.round((p[0]-low[0])/cell),Math.round((p[2]-low[2])/cell)]);
    rooms.push({area,low,high,interior,entry,outside,openings,cuts,cells,cell:round(cell),
      fill:round(fill), enclosure:round(walls/(walls+exits.length))});
  }
  function route(start,end,maxLength=25) {
    const source=nearest(start,.65),dest=nearest(end,.65);
    if(source<0 || dest<0) return false;
    const queue=[source], steps=new Map([[source,0]]);
    for(let j=0;j<queue.length;j++){
      const k=queue[j];
      if(k===dest) return true;
      if(steps.get(k)*cell>=maxLength) continue;
      for(let d=0;d<4;d++){
        const q=edges[4*k+d];
        if(!steps.has(q) && twoWay(k,q)){
          steps.set(q,steps.get(k)+1);
          queue.push(q);
        }
      }
    }
    return false;
  }
  return {nodes:n,patches,rooms,nearest,point:pos,route,
    ceiling(p){ const i=nearest(p,.65);return i<0?null:top[i]; },
    ground(p,limit){ const i=nearest(p,limit); return i<0?null:pos(i); }};
}
