// Offline only. Raw geometry and the interaction index stay local.
import {review,sameSurvey} from './catalog.mjs';
import {join,resolve} from 'node:path';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {spawn} from './spawn.mjs';
import {people} from './people.mjs';
import {terrain} from './terrain.mjs';
import {shell} from './shell.mjs';
import {render} from './view.mjs';

const [levels,spawnFile,config,dest]=process.argv.slice(2);
if(!dest) throw Error('Usage: node tools/survey/scan.mjs <levels> <all.spawn> <configs> <new output directory>');
if(existsSync(dest)) throw Error('Choose a fresh output directory');
const world=spawn(spawnFile), profiles=people(config), counts=[], rooms=[], homes=[], businesses=[];
const positions=new Map(world.paths.map(p=>[p.map+'/'+p.name,p.points]));
const smartNames=new Map(Array.from(readFileSync(join(config,'text/eng/st_smart_names.xml'),'utf8')
  .matchAll(/<string id="st_([^"]+)_name">\s*<text>([^<]*)<\/text>/g),m=>[m[1],m[2]]));
const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const coords=p=>p.map(x=>+x.toFixed(2));
const alert=/camp|fireplace|surge|restrict|anomal|zone_|treasure|secret|stash|clmbl|level_changer|story|quest|smart_terrain|inventory_box|door|teleport|shelter|sleep|bed|trade|animpoint|ladder/i;
const mapped=new Set();
for(const map of world.maps) {
  const dir=join(levels,map), objects=world.objects.filter(o=>o.map===map);
  const paths=world.paths.filter(p=>p.map===map && !/(?:_|^)look(?:_|$)/i.test(p.name));
  const valid=existsSync(join(dir,'level.ai')) && existsSync(join(dir,'level.cform'));
  const graph=valid?terrain(dir):null;
  if(valid) mapped.add(map);
  for(const npc of profiles.filter(p=>p.map===map)){
    // Only an exact map and path match supplies a job anchor. A look target is not a shop.
    const exact=npc.paths.filter(key=>positions.has(map+'/'+key) && !/look|attack|_spawn|_patrol/.test(key));
    const route=exact.find(x=>x.endsWith('_walk')) || exact[0];
    const point=route && positions.get(map+'/'+route)[0];
    npc.position=point?coords(point):null;
    npc.anchor=route || null;
    npc.ground=point && graph ? graph.ground(point,1.2):null;
    if(npc.id==='bar_visitors_barman_stalker_trader') continue;
    if(!['bartender','trader'].includes(npc.role) || !npc.tradeProfiles.length || !npc.jobs.length ||
       !npc.ground || /GENERATE_NAME|^st_/.test(npc.name)) continue;
    businesses.push({id:npc.id,map,name:npc.name,entry:npc.ground,npc:npc.id,state:npc.tasks.length?'Keep public':'Review only',
      reason:'Trade job on navigable ground. Preserve '+npc.dialogs.length+' dialogue links and '+npc.tasks.length+' task links. The location marks a job waypoint. Check player access, NPC schedules and scripted services before considering a counter.'});
  }
  const anchors=objects.filter(o=>o.section==='smart_terrain' && smartNames.has(o.name));
  const current=[];
  for(const r of graph?.rooms ?? []) {
    const near=p=>p.every((x,i)=>x>=r.low[i]-(i===1?1:1.4) && x<=r.high[i]+(i===1?2.2:1.4));
    const hits=objects.filter(o=>near(o.pos) && alert.test(o.name+' '+o.section)).map(o=>o.name);
    const patrols=paths.filter(t=>t.points.some(near)).map(t=>t.name);
    const nearest=anchors.reduce((a,b)=>!a || distance(b.pos,r.interior)<distance(a.pos,r.interior)?b:a,null);
    const place=nearest && distance(nearest.pos,r.interior)<70 ? smartNames.get(nearest.name):'';
    const conflicts=[...new Set([...hits,...patrols])];
    const residential=/village|farmstead|hamlet/i.test(place);
    // A settlement name can prioritize manual inspection. It cannot prove residential use.
    const inspect=residential && !conflicts.length && r.area>=20 && r.area<=95 && r.fill>=.5 && r.cuts.length===1 && r.cuts[0]<=2;
    const item={map,place,conflicts,inspect,...r};
    current.push(item);
    rooms.push(item);
  }
  counts.push({map,rooms:valid?current.length:null,alerts:current.filter(r=>r.conflicts.length).length});
  if(map==='l01_escape' && valid) {
    const walls=[[0,-205.9,-166,-156],[0,-195.3,-166,-156],[2,-166.15,-205.8,-195.4],[2,-156,-205.8,-195.4]];
    const structure=shell(dir,[-206,-20.5,-166],[-195,-17,-156]);
    const faces=walls.map(([axis,at,from,to],i)=>({label:['West • entrance','East','South','North'][i],
      rows:structure.wall({axis,at,from,to,bottom:-19.9,top:-17.4},.1)}));
    const existing=current.find(r=>r.openings.some(([p])=>distance(p,[-205.8,-19.84,-158.9])<.25));
    if(!existing) throw Error('Rookie Village entrance missing');
    homes.push({map,id:'rookie_west',name:'Rookie Village • West entrance',state:'Existing home',
      entry:[-204.4,-19.88,-158.9],conflicts:existing.conflicts,reason:'Residential house with a distinct west entrance. The collision survey shows missing sections around windows and a large breach on the north side.',
      repairs:['Fixed west door with two-way owner access','Timber shutters over window openings','Cladding on the damaged corners and north wall','Slices below show the original building before repairs.'],faces});
  }
}
for(const p of profiles) p.position??=null;
const bar=profiles.find(p=>p.id==='bar_visitors_barman_stalker_trader');
if(!bar || !bar.paths.includes('bar_visitors_barman_hole_walk') || !positions.has('l05_bar/bar_visitors_barman_hole_walk')) throw Error('Missing bar job');
businesses.unshift({id:'rostok_bar',name:'100 Rads',map:'l05_bar',state:'Existing business',entry:[132.3,-4.745,21],npc:bar.id,reason:'Resident Barkeep. Check dialogue, repeatable tasks and trading through each change of shift.'},
  {id:'rostok_east_yard',name:'East Yard',map:'l05_bar',state:'Existing business',entry:[168.7,0,82.6],npc:'',reason:'Independent player-founded stall. Optional hired clerk, no existing trader displaced.'});
const stats={maps:world.maps.length,surfaces:mapped.size,objects:world.objects.length,profiles:profiles.length,paths:new Set(world.paths.map(p=>p.name)).size,
  waypoints:world.paths.reduce((sum,p)=>sum+p.points.length,0),rooms:rooms.length,alerts:rooms.filter(r=>r.conflicts.length).length,
  inspections:rooms.filter(r=>r.inspect).length,services:profiles.filter(p=>p.role!=='other').length,
  commerce:businesses.length-2,dialogLinks:profiles.reduce((n,p)=>n+p.dialogs.length,0),taskLinks:profiles.reduce((n,p)=>n+p.tasks.length,0)};
const prospects=businesses.splice(2);
const catalog=review(), match=sameSurvey(rooms);
if(homes.length) Object.assign(homes[0],{index:27,price:25000,outside:[-207.9,-20.27,-158.9],locker:[-203,-19.88,-157.5]});
Object.assign(businesses[0],{price:50000,outside:[132.55,-4.824,23.35]});
Object.assign(businesses[1],{price:25000,outside:[170.1,0,82.6]});
if(match) {
  for(const [id,r] of Object.entries(catalog.homes)){
    const pieces=Object.entries(Object.groupBy(r.repairs,p=>p[0])).map(([part,rows])=>part+' × '+rows.length);
    homes.push({...r,id,state:'Module home',repairs:pieces,reason:catalog.notes[r.index]});
  }
  for(const [id,r] of Object.entries(catalog.businesses)){
    businesses.push({...r,id,state:'Independent stall',reason:catalog.notes[r.index]+' Optional hired clerk.'});
  }
}
const decisions=rooms.map((r,i)=>{
  const sites=match?[...homes,...businesses].filter(s=>s.index===i):[];
  return {id:'space_'+i,map:r.map,name:'#'+i+' · '+(sites.map(s=>s.name).join(' + ') || r.place || r.map),
    entry:r.interior,conflicts:r.conflicts,state:!match?'Unmatched survey':sites.length?'Selected site':'Kept public',
    reason:match?catalog.notes[i]:'This terrain set differs from the recorded review. Check this location separately.'};
});
Object.assign(stats,{reviewed:match?decisions.length:0,homes:homes.length,businesses:businesses.length});
const data={stats,maps:world.maps,homes,businesses,decisions,prospects,people:profiles,counts};
mkdirSync(dest,{recursive:true});
writeFileSync(join(dest,'survey.json'),JSON.stringify(data));
writeFileSync(join(dest,'spaces.json'),JSON.stringify(rooms));
writeFileSync(join(dest,'index.html'),render(data));
console.log(resolve(dest),stats);
console.log('Residential review',stats.reviewed);
console.log('Business sites',businesses.map(b=>b.name));
