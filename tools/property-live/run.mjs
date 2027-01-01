// Disposable stand only. Its per-player command queues accept fixed property actions.
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
const root=path.resolve(process.argv[2]);
const read=name=>fs.readFileSync(path.join(root,name),'utf8').trim();
const log=line=>fs.appendFileSync(path.join(root,'timeline.log'),new Date().toISOString()+' '+line+'\n');
if(read('.property-stand')!=='disposable' || process.argv[3]!=='--allow-lan-49379') throw Error('Dedicated property test stand and explicit UDP approval required');
const game='AnomalyCoopDX11AVX.exe';
const save=process.argv.find(x=>x.startsWith('--save='))?.slice(7)??'last';
if(save!=='last'&&(!/^coop_auto_[a-z0-9_-]+$/i.test(save)||!process.argv.includes('--resume')||
  !['.scoc','.scop'].every(ext=>fs.existsSync(path.join(root,'appdata_server','savedgames',save+ext)))))throw Error('Unknown stand autosave');
const clock=path.join(root,'appdata_server','property-clock.enabled');
if(process.argv.includes('--isolate-clock'))fs.writeFileSync(clock,'test world only');
else if(fs.existsSync(clock))fs.unlinkSync(clock);
let stopping=false,procs={};
function start(role){
  const active=procs[role];
  if(stopping || active && active.exitCode===null) return;
  const host=role==='server',args=['-fsltx','fsgame_'+role+'.ltx','-silent_error_mode'];
  if(host) args.push('-coop_dedicated','49379',...(process.argv.includes('--resume')?['-coop_load',save]:['-coop_new','-coop_stage','coop_new_world.ltx']),'-coop_hidden','-dbg');
  else args.push('-coop_nick',role,...(process.argv.includes('--resume')?[]:['-coop_autochoose','stalker']),'-coop_connect','127.0.0.1:49379');
  const p=spawn(path.join(root,role==='bravo'?'bin_bravo':'bin',game),args,{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  procs[role]=p;
  log('start '+role+' '+p.pid);
  p.stdin.on('error',()=>{});
  for(const stream of [p.stdout,p.stderr])stream.pipe(fs.createWriteStream(path.join(root,role+'.log'),{flags:'a'}));
  p.on('exit',code=>{log('exit '+role+' '+code);if(host) stop();});
}
function stop(){
  if(stopping)return;
  stopping=true;
  clearInterval(poller);clearTimeout(timeout);
  for(const role of ['alpha','bravo']) if(procs[role]?.exitCode===null) fs.writeFileSync(path.join(root,'appdata_'+role,'action.txt'),Date.now()+' quit');
  setTimeout(()=>procs.server.stdin.end(),1800);
  setTimeout(()=>{for(const p of Object.values(procs))if(p.exitCode===null)p.kill();},18000).unref();
}
let last=0;
const poller=setInterval(()=>{
  for(const line of read('control.txt').split(/\r?\n/).slice(last)){
    if(!line)continue;
    last++;
    log(line);
    if(line==='stop')return stop();
    if(['alpha','bravo'].includes(line))start(line);
    else if(/^coop_dbg (god|money|tp|time_to|level|spawn_item|invis|weather) [\w@=. -]+$/.test(line)) procs.server.stdin.write(line+'\n');
  }
},250);
const timeout=setTimeout(stop,30*60*1000);
process.on('SIGINT',stop);process.on('SIGTERM',stop);
fs.writeFileSync(path.join(root,'control.txt'),'');
start('server');
