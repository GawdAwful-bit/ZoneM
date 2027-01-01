// Cross sections of the static collision surface around a reviewed house.
// Dynamic spawn objects, destructible glass and door states need separate review.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function shell(dir,low,high) {
  const mesh=readFileSync(join(dir,'level.cform'));
  const start=36+12*mesh.readUInt32LE(4);
  if(mesh.readUInt32LE()!==4 || start+16*mesh.readUInt32LE(8)!==mesh.length) throw Error('Invalid collision surface');
  const v=new Float32Array(mesh.buffer,mesh.byteOffset+36,mesh.readUInt32LE(4)*3);
  const triangles=[];
  for(let o=start;o<mesh.length;o+=16) {
    const a=mesh.readUInt32LE(o)*3, b=mesh.readUInt32LE(o+4)*3, c=mesh.readUInt32LE(o+8)*3;
    if(a>=v.length || b>=v.length || c>=v.length) throw Error('Invalid triangle');
    let inside=true;
    for(let i=0;i<3;i++) if(Math.min(v[a+i],v[b+i],v[c+i])>high[i]+2 || Math.max(v[a+i],v[b+i],v[c+i])<low[i]-2) {inside=false;break;}
    if(inside) triangles.push([a,b,c]);
  }
  function slice(y) {
    const segments=[];
    for(const t of triangles) {
      const cut=[];
      for(let i=0;i<3;i++){
        const a=t[i],b=t[(i+1)%3];
        if((v[a+1]>y)===(v[b+1]>y)) continue;
        const f=(y-v[a+1])/(v[b+1]-v[a+1]);
        cut.push([v[a]+(v[b]-v[a])*f,v[a+2]+(v[b+2]-v[a+2])*f]);
      }
      if(cut.length===2) segments.push(cut);
    }
    return segments;
  }
  // For a wall at a constant X (axis 0) or Z (axis 2), probe along the normal.
  function wall({axis,at,from,to,bottom,top,depth=.32},step=.05) {
    const c=axis/2, d=1-c, rows=[];
    for(let h=0;bottom+step*h<top;h++) {
      const y=bottom+step*(h+.5), line=slice(y);
      let row='';
      for(let j=0;from+step*j<to;j++){
        const p=from+step*(j+.5);
        const hit=line.some(([a,b])=>{
          if((a[d]>p)===(b[d]>p)) return false;
          const offset=a[c]+(b[c]-a[c])*(p-a[d])/(b[d]-a[d])-at;
          return Math.abs(offset)<depth;
        });
        row+=hit?'#':'.';
      }
      rows.push(row);
    }
    return rows.reverse();
  }
  function blocked(start,end) {
    const direction=end.map((x,j)=>x-start[j]);
    const dot=(p,q)=>p[0]*q[0]+p[1]*q[1]+p[2]*q[2];
    const cross=(p,q)=>[p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]];
    const edge=(a,b)=>[v[b]-v[a],v[b+1]-v[a+1],v[b+2]-v[a+2]];
    for(const [a,b,c] of triangles){
      const e=edge(a,b),f=edge(a,c),normal=cross(direction,f),det=dot(e,normal);
      if(Math.abs(det)<1e-8) continue;
      const diff=start.map((x,j)=>x-v[a+j]),u=dot(diff,normal)/det;
      if(u<0 || u>1) continue;
      const side=cross(diff,e),w=dot(direction,side)/det;
      if(w<0 || u+w>1) continue;
      const t=dot(f,side)/det;
      if(t>0 && t<1) return true;
    }
    return false;
  }
  return {slice,wall,blocked};
}
