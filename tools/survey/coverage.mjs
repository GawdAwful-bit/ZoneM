// Static collision check in the frame of each private room. Sample from 15 cm
// to 2.35 metres above the floor, allowing for the wall outside the deed.
const models={
  door:[[-1.3,0,0],[0,2.45,.051]],shutter:[[-.69,.026,-.03],[.69,1.736,.03]],
  cladding:[[-.776,-.055,-2.471],[.742,.088,2.450]],beam:[[0,0,0],[3.012,.269,.042]],
  patch:[[-1.617,.136,0],[-.019,2.201,.109]]
};
const rad=a=>a*Math.PI/180;
function bounds([kind,x,y,z,yaw,bank],transform){
  const h=rad(yaw),b=rad(bank),corners=[], [l,r]=models[kind];
  for(const a of [l[0],r[0]]) for(const t of [l[1],r[1]]) for(const v of [l[2],r[2]]){
    const u=Math.cos(b)*a+Math.sin(b)*t;
    corners.push([...transform([x+Math.cos(h)*u-Math.sin(h)*v,z+Math.sin(h)*u+Math.cos(h)*v]),
      y-Math.sin(b)*a+Math.cos(b)*t]);
  }
  return [0,1,2].map(i=>[Math.min(...corners.map(p=>p[i])),Math.max(...corners.map(p=>p[i]))]);
}
export function coverage(geometry,h){
  const a=h.low,b=h.high;
  const zones=h.zones ?? [[(a[0]+b[0])/2,(a[2]+b[2])/2,0,(b[0]-a[0])/2,(b[2]-a[2])/2]];
  const result=[];
  for(const zone of zones){
    const [cx,cz,angle,w,d]=zone,c=Math.cos(rad(angle)),s=Math.sin(rad(angle));
    const local=([x,z])=>[(x-cx)*c+(z-cz)*s,(z-cz)*c-(x-cx)*s];
    const panels=h.repairs.map(r=>bounds(r,local));
    // Adjacent rooms behind the same door share an internal passage.
    const neighbours=zones.filter(z=>z!==zone && z[2]===angle).map(([x,z,,w,d])=>[...local([x,z]),w,d]);
    for(const axis of [0,1]) for(const sign of [-1,1]){
      const i=1-axis,edge=axis?d:w,len=axis?w:d,step=.05;
      const reaches=t=>t>=edge-.15 && t<=edge+1.1;
      const across=panels.filter(p=>p[axis].some(x=>reaches(sign*x)) && p[axis][1]-p[axis][0]<.35);
      let before=0,after=0,max=0,where;
      for(let j=0;j<44;j++){
        const y=h.entry[1]+.15+step*(j+.5);
        const line=geometry.slice(y).map(pair=>pair.map(local));
        let run=0;
        for(let t=-len+step/2;t<len;t+=step){
          const shared=neighbours.some(q=>Math.abs(t-q[i])<q[i+2]+.03 && Math.abs(sign*edge-q[axis])<q[axis+2]+.25);
          const solid=shared || line.some(([u,v])=>(u[i]>t)!==(v[i]>t) &&
            reaches(sign*(u[axis]+(v[axis]-u[axis])*(t-u[i])/(v[i]-u[i]))));
          if(!solid) before++;
          if(!solid && !across.some(p=>t>=p[i][0] && t<=p[i][1] && y>=p[2][0] && y<=p[2][1])){
            run++;after++;
            if(run>max){ max=run;where=[+(t-step*(run-1)).toFixed(2),+t.toFixed(2),+y.toFixed(2)]; }
          }else run=0;
        }
      }
      result.push({wall:(axis?'Z':'X')+(sign>0?'+':'-'),before,after,width:+(max*step).toFixed(2),where});
    }
  }
  return result;
}
