import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { startWorker } from '../dedicated/worker.mjs';
import { openWorld } from '../src/persistence.mjs';
import { openTraining } from '../src/training.mjs';
import { startServer } from '../src/server.mjs';
import { connect } from '../client/session.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';
import { runProgressionRecovery } from './progression-recovery.mjs';

const nonce=()=>randomBytes(16).toString('hex');
function check(value,message) { if(!value)throw Error(message); }

async function login(dbPath,accounts,expected) {
  const db=new DatabaseSync(dbPath);
  const sessions=[];
  let server;
  try {
    server=await startServer({host:'127.0.0.1',port:0,playtest:true,dbPath,accounts,training:openTraining(db)});
    const frames=await Promise.all(Object.keys(accounts).map((id,index)=>new Promise((resolve,reject)=>{
      const task=connect({port:server.port,host:'127.0.0.1',token:accounts[id],build:PLAYTEST,id},
        cordonSpawn(index),m=>{if(m.type==='welcome')resolve(m)},reject);
      sessions.push(task);
      const timer=setTimeout(()=>reject(Error('No native training welcome')),6000);
      timer.unref();
    })));
    check(frames[0].characterId!==frames[1].characterId && !frames[1].training,'Training crossed accounts');
    const view=frames[0].training;
    check(expected ? view?.id==='task_fanat_training_1' && view.stage===0 && view.status==='selected'
      : view===undefined,'Training reconnect did not match native evidence');
    return frames.map(row=>row.characterId);
  } finally {
    for(const session of sessions)session.close();
    await server?.close();
    db.close();
  }
}

export async function runTrainingLive({source,root,live},{recover=runProgressionRecovery,start=startWorker}={}) {
  check(live===true && source && root,'Use --live --source STOPPED_GAME --root NEW_DIRECTORY');
  source=realpathSync(source);
  root=join(realpathSync(dirname(resolve(root))),basename(resolve(root)));
  const suffix=relative(source,root);
  check(suffix && (isAbsolute(suffix)||suffix==='..'||suffix.startsWith('..'+sep)),'Use a new root outside the game');
  mkdirSync(root);
  const dbPath=join(root,'training.sqlite');
  const db=new DatabaseSync(dbPath);
  const accounts={alpha:nonce()+nonce(),bravo:nonce()+nonce()};
  try {
    const world=openWorld(db);
    const ids=Object.keys(accounts).map(id=>world.character(id).id);
    world.checkpoint(ids.map((characterId,i)=>({characterId,pose:{id:Object.keys(accounts)[i],...cordonSpawn(i)}})));
    const ledger=openTraining(db);
    const worker=nonce();
    const before=await login(dbPath,accounts,false);
    let action,scope,boot=0;
    const report=await recover({source,destination:join(root,'native'),live:true},{
      start:(directory,options)=>start(directory,{...options,authorizeBoot({level,epoch}){
        if(level!=='l01_escape'||++boot>2)return false;
        if(boot===1) {
          scope={worker,workerEpoch:epoch,characterId:ids[0]};
          action=ledger.reserve(scope);
          return !!action && !ledger.reserve({...scope,characterId:ids[1]});
        }
        return !!action && epoch!==scope.workerEpoch && !ledger.reserve({...scope,workerEpoch:epoch});
      }})
    });
    check(report.passed && boot===2 && ledger.confirm(action,report) && ledger.confirm(action,report),
      'Native recovery could not confirm the reserved character');
    const after=await login(dbPath,accounts,true);
    check(ids.every((id,i)=>before[i]===id&&after[i]===id),'Player identity changed on reconnect');
    const result={passed:true,boots:boot,players:after.length,ownerOnly:true,checkpoint:report.checkpoint};
    writeFileSync(join(root,'training-report.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
    return result;
  } finally {db.close()}
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const {values}=parseArgs({options:{source:{type:'string'},root:{type:'string'},live:{type:'boolean'}}});
  console.log(await runTrainingLive(values));
}
