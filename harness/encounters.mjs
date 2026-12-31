// Choose two existing, separated groups. Only the test characters will be moved.
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
function entryFor(actor,geometry,range) {
  for(let i=0;i<24;i++){
    const angle=i*Math.PI/12;
    const node=geometry.nearestNode({x:actor.x+range*Math.cos(angle),y:actor.y,z:actor.z+range*Math.sin(angle)},
      {radius:0.75,maxVertical:0.9});
    if(node && geometry.clearShot({...node,y:node.y+1.5},{...actor,y:actor.y+(actor.kind==='m'?0.45:1.25)}))
      return {x:node.x,y:node.y,z:node.z};
  }
}
export function planEncounters(population,geometry,mode="mixed"){
  const gunmen=population.filter(p=>p.hp>0.9 && p.kind==='s' && p.held && p.section.includes('bandit'));
  const mutants=population.filter(p=>p.hp>0.8 && p.kind==='m' && /^(dog|boar|pseudodog|cat|flesh)_/.test(p.section))
    .sort((a,b)=>Number(!a.section.startsWith('dog'))-Number(!b.section.startsWith('dog')));
  const group=(actor,entry)=>({actor,entry,sources:population.filter(p=>p.hp>0 && p.kind===actor.kind &&
    distance(p,actor)<45).map(p=>Number(/^e(\d+)_/.exec(p.id)?.[1])).filter(Number.isSafeInteger)});
  if(!["mixed","mutants","gunmen"].includes(mode))throw Error("Unknown encounter pair");
  const first=mode==="mutants"?mutants:gunmen;
  const second=mode==="gunmen"?gunmen:mutants;
  for(const left of first){
    const a=entryFor(left,geometry,left.kind==="m"?2:8);
    if(!a)continue;
    for(const right of second){
      if(distance(left,right)<200)continue;
      const b=entryFor(right,geometry,right.kind==="m"?2:8);
      if(b)return [group(left,a),group(right,b)];
    }
  }
  throw Error('No separated stock encounters with visible graph nodes');
}

export function verifyStrikes(plan,frames,startHP){
  const seen=new Set();
  for(const [i,frame] of frames.entries()){
    for(const hit of frame.hits){
      if(seen.has(hit.seq) || plan[1-i].sources.includes(hit.source))
        throw Error('Native strike reached the wrong player or both players');
      seen.add(hit.seq);
    }
  }
  return frames.length===2 && frames.every((frame,i)=>frame.hp<startHP[i]-0.0001 &&
    frame.hits.some(hit=>hit.seq>0 && frame.ack>=hit.seq && plan[i].sources.includes(hit.source) &&
      (plan[i].actor.kind==="s"?hit.type===1:[2,3].includes(hit.type))));
}
