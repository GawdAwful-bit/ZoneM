// Drive the ZoneM property modules on a running disposable test stand.
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {review} from '../survey/catalog.mjs';
const root=path.resolve(process.argv[2]),who=process.argv[3],levels=process.argv.slice(4);
if(!fs.existsSync(path.join(root,'.property-stand')) || !['alpha','bravo'].includes(who) || !levels.length)throw Error('Use a test stand, player name and level list');
const app=path.join(root,'appdata_'+who);
const result=path.join(app,'results.txt');
const shots=path.join(app,'screenshots');
const evidence=path.join(root,'evidence');
fs.mkdirSync(evidence,{recursive:true});
const {homes,businesses}=review();
homes.rookie_west={map:'l01_escape',outside:[-207.9,-20.27,-158.9],entry:[-204.4,-19.88,-158.9],locker:[-203,-19.88,-157.5],door:[-206,-19.88,-158.9]};
businesses.rostok_east_yard={map:'l05_bar',outside:[170.1,0,82.6],entry:[168.7,0,82.6],worker:true};
businesses.rostok_bar={map:'l05_bar',outside:[132.55,-4.824,23.35],entry:[132.3,-4.745,21]};
function log(s){fs.appendFileSync(path.join(evidence,who+'.txt'),new Date().toISOString()+' '+s+'\n');console.log(s)}
function host(s){fs.appendFileSync(path.join(root,'control.txt'),'coop_dbg '+s+'\n')}
const tp=([x,y,z])=>host('tp @'+who+' x='+x+' y='+y+' z='+z);
async function action(cmd,timeout=3600){
  const nonce=String(Date.now());
  const end=Date.now()+timeout;
  fs.writeFileSync(path.join(app,'action.txt'),nonce+' '+cmd+'\n');
  while(Date.now()<end){
    await wait(120);
    const lines=fs.readFileSync(result,'utf8').split(/\r?\n/).filter(l=>l.startsWith(nonce+' '));
    if(lines.length && !lines.at(-1).includes(' bread ')){
      if(!cmd.startsWith('status') && !cmd.startsWith('look')) log(lines.join('\n'));
      return lines.at(-1);
    }
  }
  throw Error(who+' timed out '+cmd);
}
async function shoot(id,label){
  const current=()=>fs.existsSync(shots)?fs.readdirSync(shots).filter(s=>s.endsWith('.jpg')).sort().at(-1):'';
  const prev=current();
  await action('shot');
  for(let i=0;i<14;i++){
    await wait(130);
    const f=current();
    if(f && f!==prev){
      await wait(100);
      fs.copyFileSync(path.join(shots,f),path.join(evidence,id+'-'+label+'.jpg'));
      return;
    }
  }
  log('MISSING IMAGE '+id+' '+label);
}
async function travel(map){
  if(!(await action('status')).includes(' '+map+' ')){
    log('TRAVEL '+map);host('level @'+who+' name='+map);
    await wait(4200);
    const end=Date.now()+82000;
    while(Date.now()<end){
      const status=await action('status',65000);
      if(status.includes(' '+map+' '))break;
      await wait(1450);
    }
    if(!(await action('status')).includes(' '+map+' '))throw Error('travel failed '+map);
    await wait(1700);
  }
  host('god @'+who+' on=1');host('invis @'+who+' on=1');
}
async function visit(id,h){
  const act=op=>action(op+' '+id);
  tp(h.outside);
  await wait(750);
  let v=await act('view');
  if(v.includes(' false ')){await wait(1700);tp(h.outside);await wait(1300);v=await act('view')}
  await act('look');await wait(450);
  if(h.door && v.includes('state=occupied')){
    const enter=await act('enter');
    if(!enter.includes('false Private property'))log('FAIL unauthorized entry '+id);
    tp(h.entry);await wait(1900);
    const status=await action('status');
    const [x,y,z]=status.split(/\s+/).slice(3,6).map(Number);
    const err=Math.hypot(x-h.outside[0],y-h.outside[1],z-h.outside[2]);
    log((err<1?'EJECTED ':'FAIL ejection ')+id+' '+status);
    return;
  }
  if(v.includes('state=available')){
    const buy=await act('buy');
    if(!buy.includes(' true ')){log('FAIL buy '+id);return}
    await wait(1250); v=await act('view');
  }
  if(!v.includes('state=mine')){log('FAIL view '+id);return}
  if(h.door){
    await wait(1400);await act('look');await wait(400);
    await act('scan');await shoot(id,'door');
    if(!(await act('enter')).includes(' true ')){log('FAIL entry '+id);return}
    await wait(750);
    await action('look '+id+' locker');
    await wait(710);await act('scan');await shoot(id,'inside');
    await act('exit');await wait(520);
    const status=await action('status');
    log('EXIT '+id+' '+status);
  }else{
    if(h.worker && v.includes('hired=false'))await act('hire');
    await wait(2700);
    await act('scan');v=await act('view');
    if(!v.includes('open=true'))log('FAIL clerk '+id);
    await shoot(id,'clerk');
    await act('enter');await wait(4200);
    await act('scan');v=await act('view');
    if(!v.includes('staffed=true'))log('FAIL shift '+id);
    tp(h.outside);await wait(3800);
    await act('scan');v=await act('view');
    if(!v.includes('open=true')||!v.includes('staffed=false'))log('FAIL return '+id);
  }
}
for(const map of levels){
  const records=Object.entries({...homes,...businesses}).filter(([id,r])=>r.map===map &&
    (!process.env.ZM_SITES || new RegExp(process.env.ZM_SITES).test(id)));
  if(!records.length)throw Error('Unknown property map');
  await travel(map);
  for(const [id,r] of records)await visit(id,r);
}
log('END '+levels.join(','));
