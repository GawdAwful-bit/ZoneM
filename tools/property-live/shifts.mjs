// Coordinate clock changes across two already connected clients in a disposable world.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=path.resolve(process.argv[2]);
if(!fs.existsSync(path.join(root,'.property-stand'))||process.argv[3]!=='--advance-clock')
  throw Error('Use an isolated stand and --advance-clock. This moves the world forward six days.');
const rounds=path.join(root,'evidence','cycles');
fs.mkdirSync(rounds,{recursive:true});
const cycle=path.basename(fs.mkdtempSync(path.join(rounds,'visit-')));
const schedule={
  alpha:['zaton','jupiter','pripyat','l10_red_forest','l08_yantar'],
  bravo:['k00_marsh','l04_darkvalley','y04_pole','l05_bar','k02_trucks_cemetery']
};
const tour=fileURLToPath(new URL('./tour.mjs',import.meta.url));
const procs=Object.entries(schedule).map(([who,maps])=>spawn(process.execPath,[tour,root,who,...maps],{
  env:{...process.env,ZM_CYCLE:cycle,ZM_AUDIT:'cycle',ZM_SITES:''},windowsHide:true,stdio:'inherit'
}));
for(const p of procs)p.on('exit',code=>{
  if(code!==0){
    process.exitCode=1;
    for(const other of procs)if(other!==p&&other.exitCode===null)other.kill();
  }
});
