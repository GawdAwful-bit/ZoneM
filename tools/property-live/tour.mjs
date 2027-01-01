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
// Stock climbable centers reported by tools/survey/security.mjs.
const ladders={
  garbage_depot_upper_loft:[-111.08,11.51,-1.70],
  dark_valley_forward_caretaker:[93.04,2.21,-75.30],
  dead_city_vantage_lodge:[-168.22,9.03,-225.27],
  dead_city_north_lodge:[122.23,2.79,63.18],
  dead_city_west_lodge:[-147.89,2.82,-90.85]
};
const {homes,businesses}=review();
homes.rookie_west={map:'l01_escape',outside:[-207.9,-20.27,-158.9],entry:[-204.4,-19.88,-158.9],locker:[-203,-19.88,-157.5],door:[-206,-19.88,-158.9]};
businesses.rostok_east_yard={map:'l05_bar',outside:[170.1,0,82.6],entry:[168.7,0,82.6],worker:'zm_east_yard_clerk'};
businesses.rostok_bar={map:'l05_bar',outside:[132.55,-4.824,23.35],entry:[132.3,-4.745,21]};
function log(s){
  if(/^(FAIL |MISSING IMAGE )/.test(s))process.exitCode=1;
  fs.appendFileSync(path.join(evidence,who+'.txt'),new Date().toISOString()+' '+s+'\n');
  console.log(s);
}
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
// Each client visits six sites. Both must finish a sample before the world clock advances.
let station=0;
async function barrier(label){
  const dir=path.join(evidence,'cycles',process.env.ZM_CYCLE);
  const marker=role=>path.join(dir,station+'-'+label+'-'+role);
  fs.writeFileSync(marker(who),'ready',{flag:'wx'});
  const until=Date.now()+110000;
  while(!fs.existsSync(marker(who==='alpha'?'bravo':'alpha'))){
    if(Date.now()>until)throw Error('Other client did not finish '+label);
    await wait(200);
  }
}
async function cycle(id,h){
  station++;
  const expected=h.worker||'bar_visitors_barman_stalker_trader';
  await barrier('ready');
  for(const hour of [6,13,23]){
    if(who==='alpha')host('time_to h='+hour+' m=5');
    const until=Date.now()+25000;
    let consecutive=0;
    while(Date.now()<until){
      await wait(1200);
      const clock=await action('clock '+id);
      const [, , ,hours,minutes]=clock.split(' ').map(Number);
      if(hours!==hour||minutes<5){consecutive=0;continue}
      const scan=await action('scan '+id);
      const v=await action('view '+id);
      const good=scan.split(' ').includes(expected+'=1')&&v.includes('open=true')&&v.includes('staffed=false');
      consecutive=good?consecutive+1:0;
      if(consecutive>=2)break;
    }
    if(consecutive<2)throw Error('No stable shift at '+id+' hour '+hour);
    log('SHIFT '+id+' '+hour);
    await barrier(hour);
  }
  log('COVERED '+id);
}
async function audit(id,h,mode){
  const act=op=>action(op+' '+id);
  let v;
  for(let i=0;i<6;i++){
    tp(h.outside);
    await wait(950);
    v=await act('view');
    if(v.includes(' true '))break;
    await wait(1100);
  }
  if(!v.includes(' true '))throw Error('Cannot reach '+id);
  if(mode==='cycle')return cycle(id,h);
  if(mode==='ladder'){
    if(!v.includes('state=occupied'))throw Error('Use the visitor at '+id);
    const stored=await act('locker');
    if(!stored.includes('boxes=1')||!stored.includes('stored=1'))throw Error('Loaded locker required at '+id);
    const bag=stored.match(/bag=\d+/)[0];
    const [x,y,z]=ladders[id];
    // Check the ladder itself, then simulate landing beyond its nearest wall.
    const clamp=(x,i)=>Math.max(h.low[i]+.7,Math.min(h.high[i]-.7,x));
    for(const start of [[x,y,z],[clamp(x,0),h.high[1]+.35,clamp(z,2)],[clamp(x,0),h.entry[1]+.75,clamp(z,2)]]){
      tp(start);await wait(850);
      const attempt=await act('retrieve');
      if(!/item=\d+/.test(attempt))throw Error('No item to challenge at '+id);
      await wait(1400);
      const checked=await act('locker');
      if(!checked.includes('boxes=1 '+bag+' stored=1 '))throw Error('Locker changed at '+id);
      const pos=(await action('status')).split(/\s+/).slice(3,6).map(Number);
      if(!pos.every(Number.isFinite)||pos.every((v,i)=>v>=h.low[i]&&v<=h.high[i]))throw Error('Unexpected landing at '+id);
      log('PROTECTED '+id+' '+start+' -> '+pos);
    }
    return;
  }
  if(mode==='deposit'||mode==='retrieve'){
    if(!v.includes('state=mine'))throw Error('Missing owner for '+id);
    if(!(await act('enter')).includes('true Welcome home'))throw Error('Entry '+id);
    await wait(750);
    const len=Math.hypot(h.entry[0]-h.locker[0],h.entry[2]-h.locker[2]);
    tp(h.locker.map((x,i)=>i===1?x:x+(h.entry[i]-x)*Math.min(1,.85/len)));
    const checkpoint=path.join(evidence,id+'.json');
    const take=mode==='retrieve';
    const sample=async()=>{
      const s=await act('locker');
      const m=s.match(/boxes=1 bag=(\d+) stored=(\d+) item=.*? box=(\d+) distance=([\d.]+)/);
      return m&&Number(m[4])<2.5?{bag:+m[1],stored:+m[2],box:m[3]}:null;
    };
    let before;
    for(let i=0;i<8&&!before;i++){await wait(600);before=await sample()}
    if(!before)throw Error('No unique locker near '+id);
    const key=take?JSON.parse(fs.readFileSync(checkpoint,'utf8')):null;
    if(take?(key.box!==before.box||before.stored!==1):before.stored!==0||!before.bag)throw Error('Wrong starting balance at '+id);
    const moved=await act(mode);
    const item=moved.match(/item=(\d+)/)?.[1];
    if(!item||take&&item!==key.item)throw Error('Item ID changed at '+id);
    for(let i=0;i<8;i++){
      await wait(450);
      const after=await sample();
      if(after?.box===before.box && after.stored===(take?0:1) && after.bag===before.bag+(take?1:-1)){
        if(!take)fs.writeFileSync(checkpoint,JSON.stringify({item,box:after.box}));
        log('VERIFIED '+mode+' '+id+' '+item);
        return;
      }
    }
    throw Error('Move not confirmed at '+id);
  }
  if(mode==='shifts'){
    const expected=h.worker||'bar_visitors_barman_stalker_trader';
    for(let i=0;i<3;i++){
      await wait(2400);
      await act('clock');
      const scan=await act('scan');
      v=await act('view');
      if(!scan.split(' ').includes(expected+'=1')||!v.includes('open=true')||!v.includes('staffed=false')){
        if(i===2) log('FAIL shift '+id);
      } else if(i>=1){log('COVERED '+id);return}
    }
    return;
  }
  if(!v.includes('state=occupied'))throw Error('Use the nonowner for '+id);
  await wait(1500);
  const scan=await act('scan');
  if(!scan.includes('zm_home_door='))log('FAIL missing door '+id);
  if(!(await act('sweep')).includes(' clear=0,0,0,0 '))log('FAIL open ray '+id);
  await act('roof');
  for(const height of [.55,1.25,1.8]){
    const shot=await action('fire '+id+' '+height);
    const key=shot.split(' ')[0];
    await wait(330);
    const hits=fs.readFileSync(result,'utf8').split(/\r?\n/).filter(l=>l.startsWith('bullet '+key+' '));
    log('TRAJECTORY '+id+' '+height+' '+hits.join(' / '));
    if(!hits.some(l=>l.includes(' zm_home_door ')))log('FAIL open shot '+id+' '+height);
  }
  const [x,y,z]=h.entry;
  // Start near the top of the private volume, then check the floor below it.
  for(const lift of [2.25,1.2]){
    tp([x,y+lift,z]);await wait(1900);
    const p=(await action('status')).split(/\s+/).slice(3,6).map(Number);
    const dist=Math.hypot(...p.map((v,i)=>v-h.outside[i]));
    log((dist<1?'EJECTED ':'CHECK LANDING ')+id+' drop='+lift+' '+p);
  }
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
  const records=Object.entries({...homes,...businesses}).filter(([id,r])=>r.map===map && (process.env.ZM_AUDIT!=="ladder" || ladders[id]) &&
    (!process.env.ZM_AUDIT || (!['shifts','cycle'].includes(process.env.ZM_AUDIT))===!!r.door) &&
    (!process.env.ZM_SITES || new RegExp(process.env.ZM_SITES).test(id)));
  if(!records.length)throw Error('Unknown property map');
  await travel(map);
  for(const [id,r] of records){
    const mode=process.env.ZM_AUDIT;
    if(mode==="cycle"&&!/^visit-[A-Za-z0-9]+$/.test(process.env.ZM_CYCLE??""))throw Error("Use shifts.mjs for paired checks");
    if(mode && !['security','shifts','deposit','retrieve','ladder','cycle'].includes(mode))throw Error('Unknown audit');
    if(mode)await audit(id,r,mode);else await visit(id,r);
  }
}
log('END '+levels.join(','));
