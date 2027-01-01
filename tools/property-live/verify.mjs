// Check complete rounds without copying personal profile data out of the stand.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {packageHomes} from '../survey/security.mjs';
import {review} from '../survey/catalog.mjs';

const root=path.resolve(process.argv[2]);
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
assert.equal(read('.property-stand').trim(),'disposable');
const roles=['alpha','bravo'];
const lines=roles.flatMap(role=>read('evidence/'+role+'.txt').split(/\r?\n/)
  .map(line=>({role,time:Date.parse(line.split(' ')[0]),line})));
const events=read('timeline.log').split(/\r?\n/).map(line=>({time:Date.parse(line.split(' ')[0]),line}));
const {homes,businesses}=review();
const items=new Set(),boxes=new Set();
const find=token=>lines.filter(x=>x.line.endsWith(' '+token));
for(const id of ['rookie_west',...Object.keys(homes)]){
  const {item,box}=JSON.parse(read('evidence/'+id+'.json'));
  assert(!items.has(item)&&!boxes.has(box),id+' duplicate identity');
  items.add(item);boxes.add(box);
  const put=find('VERIFIED deposit '+id+' '+item);
  const take=find('VERIFIED retrieve '+id+' '+item);
  assert(put.length===1 && take.length===1 && put[0].role===take[0].role,id+' missing or repeated transfer');
  const between=events.filter(e=>e.time>put[0].time&&e.time<take[0].time);
  const exit=between.find(e=>e.line.endsWith(' exit server 0'));
  assert(exit&&between.some(e=>e.time>exit.time&&e.line.includes(' start server ')),id+' no clean restart');
}
console.log('Verified '+items.size+' physical items in separate lockers across a server restart.');
if(process.argv.includes('--lockers-only'))process.exit(0);
const props=packageHomes(fs.readFileSync(new URL('../../modules/packages/zm_housing/gamedata/scripts/zm_properties.script',import.meta.url),'utf8'));
const probes=roles.flatMap(role=>read('appdata_'+role+'/results.txt').split(/\r?\n/));
for(const id of ['rookie_west',...Object.keys(homes)]){
  const sweep=probes.filter(s=>s.includes(' sweep '+id+' clear=')).sort((a,b)=>parseInt(a)-parseInt(b)).at(-1);
  assert(sweep?.includes(' clear=0,0,0,0 '),id+' investigate open rays');
  const upper=lines.filter(x=>x.line.includes(' '+id+' drop=2.25 ')).sort((a,b)=>a.time-b.time).at(-1);
  const y=Number(upper?.line.split(' ').at(-1).split(',')[1]);
  assert(upper&&(upper.line.includes(' EJECTED ')||y>props[id].high[1]),id+' upper landing');
  for(const h of [.55,1.25,1.8]){
    assert(lines.some(x=>x.line.includes(' TRAJECTORY '+id+' '+h+' ')&&x.line.includes(' zm_home_door ')),id+' missing door impact '+h);
  }
  assert(lines.some(x=>x.line.includes(' EJECTED '+id+' drop=1.2 ')),id+' landing');
}
for(const id of ['dark_valley_forward_caretaker','garbage_depot_upper_loft','dead_city_vantage_lodge','dead_city_west_lodge','dead_city_north_lodge']){
  const probes=lines.filter(x=>x.line.includes(' PROTECTED '+id+' '));
  assert.equal(new Set(probes.map(x=>x.line.split(' -> ')[0].split(' ').at(-1))).size,3,id+' incomplete ladder approaches');
}
for(const id of ['rostok_east_yard','rostok_bar',...Object.keys(businesses)]){
  if(process.argv.includes('--cycles'))for(const hour of [6,13,23])assert(find('SHIFT '+id+' '+hour).length,id+' missing shift at '+hour);
  assert(find('COVERED '+id).length,id+' no verified shift');
}
console.log('Verified door impacts, ray sweeps, elevated landings, ladder approaches and counter coverage.');
