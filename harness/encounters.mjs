// Choose two existing, separated groups. Only the test characters will be moved.
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const groupRadius=45;
const minSeparation=200;
const isGunman=p=>p.hp>0.9 && p.kind==='s' && p.held && p.section?.includes('bandit');
// Patrols can separate while the clients load. Exclude a single cluster early.
export function canStageGunmen(population,preflight=false){
  const actors=population.filter(isGunman);
  return actors.some((left,i)=>actors.some((right,j)=>j>i && distance(left,right)>=(preflight?2*groupRadius:minSeparation)));
}
function entryFor(actor,geometry,range) {
  // Preserve the original 15-degree choices, then fill the gaps around cover.
  for(let i=0;i<72;i++){
    // Approach in view first. Monolith heading zero faces +Z.
    const j=i%24;
    const offset=(j%2?1:-1)*Math.ceil(j/2)*Math.PI/12 + (i<24?0:i<48?1:-1)*Math.PI/36;
    const angle=Math.PI/2+(actor.yaw??0)+offset;
    const node=geometry.nearestNode({x:actor.x+range*Math.cos(angle),y:actor.y,z:actor.z+range*Math.sin(angle)},
      {radius:0.75,maxVertical:0.9});
    if(node && geometry.clearShot({...node,y:node.y+1.5},{...actor,y:actor.y+(actor.kind==='m'?0.45:1.25)}))
      return {x:node.x,y:node.y,z:node.z};
  }
}
export function planEncounters(population,geometry,mode="mixed"){
  const gunmen=population.filter(isGunman)
    .sort((a,b)=>Number(!!a.engaged)-Number(!!b.engaged));
  const mutants=population.filter(p=>p.hp>0.8 && p.kind==='m' && /^(dog|boar|pseudodog|cat|flesh)_/.test(p.section))
    .sort((a,b)=>Number(!a.section.startsWith('dog'))-Number(!b.section.startsWith('dog')));
  const group=(actor,entry)=>({actor,entry,sources:population.filter(p=>p.hp>0 && p.kind===actor.kind &&
    distance(p,actor)<groupRadius).map(p=>Number(/^e(\d+)_/.exec(p.id)?.[1])).filter(Number.isSafeInteger)});
  const military=population.filter(p=>p.hp>0.9 && p.kind==='s' && p.held && /^sim_default_military_[0-4]$/.test(p.section));
  if(!["mixed","mutants","gunmen","patrols"].includes(mode))throw Error("Unknown encounter pair");
  const first=mode==="mutants"?mutants:gunmen;
  const second=mode==="patrols"?military:mode==="gunmen"?gunmen:mutants;
  for(const left of first){
    const a=entryFor(left,geometry,left.kind==="m"?2:8);
    if(!a)continue;
    for(const right of second){
      if(distance(left,right)<minSeparation)continue;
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
