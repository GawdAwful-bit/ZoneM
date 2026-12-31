import {existsSync,lstatSync,readFileSync,writeFileSync,renameSync,unlinkSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';

function regular(path,limit=512*1024*1024) {
  const s=lstatSync(path);
  if(!s.isFile() || s.isSymbolicLink() || s.nlink!==1 || s.size===0 || s.size>limit) throw Error('Unsafe or empty checkpoint file');
  return readFileSync(path);
}
function digest(path){
  const data=regular(path);
  return {bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
}
function publish(path,data){
  const tmp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,data,{flag:'wx',flush:true});
  renameSync(tmp,path);
}
const load=path=>JSON.parse(regular(path,4096));
function verifySlot(folder,name,scope){
  const meta=join(folder,name+'.json');
  const save=join(folder,name+'.scop'),script=join(folder,name+'.scoc');
  if (!existsSync(meta)){
    if(existsSync(save)||existsSync(script)) throw Error('Unowned checkpoint slot');
    return;
  }
  const entry=load(meta);
  if(entry.schema!==1||entry.scope!==scope||entry.save?.sha256!==digest(save).sha256 ||
     (entry.script?.sha256??null)!==(existsSync(script)?digest(script).sha256:null))
    throw Error('Cannot replace a changed or foreign checkpoint');
}
export function playerCheckpoints(dir,resume,notify) {
  const saves=join(dir,'..','zonem_saves');
  const request=join(dir,'player-checkpoint.txt'),reply=join(dir,'player-saved.txt');
  let plan,job,last=performance.now(),locked=false,slot;
  let generation=0;
  function cancel(){
    ++generation;
    if(job && existsSync(request) && readFileSync(request,'utf8')===job.command) unlinkSync(request);
    job=undefined;
  }
  async function welcome(message,activeLevel=message.spawn.level) {
    cancel();
    if(locked)return;
    const current=generation;
    plan=undefined;
    const next=await resume.checkpoint(message,activeLevel);
    if (current!==generation) return;
    if(!next){plan=undefined;return;}
    const {scope,worldId,characterId,level}=next;
    if(!/^[0-9a-f]{64}$/.test(scope)||!/^[0-9a-f]{32}$/.test(worldId)||
       !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(characterId)||
       !['l01_escape','l02_garbage','l03_agroprom','k01_darkscape'].includes(level) || ![0,1].includes(next.slot) ||
       worldId!==message.worldId || characterId!==message.characterId || level!==activeLevel)
      throw Error('Mismatched checkpoint identity');
    const base='zonem_player_'+worldId+'_'+characterId.replaceAll('-','');
    if(next.name!==base+'_'+next.slot || (plan&&plan.base!==base)) throw Error('Checkpoint namespace changed');
    plan={scope,worldId,characterId,level,base};
    slot=next.slot;
    mkdirSync(saves,{recursive:true});
    const folder=lstatSync(saves);
    if(!folder.isDirectory()||folder.isSymbolicLink())throw Error('Unsafe save directory');
    for(const file of [request,reply])if(existsSync(file))unlinkSync(file);
  }
  function tick(level,manual=false) {
    if(locked||!plan||plan.level!==level) return;
    const now=performance.now();
    const {scope,worldId,characterId,base}=plan;
    const pointer=join(saves,base+'.json');
    if(!job) {
      if(!manual && now-last<60000)return;
      const stem='zonem_player_'+randomUUID().replaceAll('-','');
      const command='ZMCP1 manual '+stem+'\n';
      if(existsSync(reply)||existsSync(request))throw Error('Stale checkpoint mailbox');
      publish(request,command);
      job={stem,command,at:now};
      return;
    }
    if(now-job.at>30000)throw Error('Native player checkpoint timed out');
    if(!existsSync(reply))return;
    const line=readFileSync(reply,'utf8');
    if(!line.endsWith('\n'))return;
    const stem=job.stem;
    const marshal=line===stem+' marshal\n';
    if(!marshal && line!==stem+' native\n')throw Error('Unexpected native checkpoint receipt');
    const name=base+'_'+slot;
    if(existsSync(pointer)){
      const prior=load(pointer);
      if(prior.schema!==1||prior.scope!==scope||prior.slot!==1-slot)throw Error('Active checkpoint changed');
    } else if(slot!==0)throw Error('Missing current checkpoint pointer');
    verifySlot(saves,name,scope);
    const file=join(saves,stem),out=join(saves,name);
    const save=digest(file+'.scop'),script=marshal?digest(file+'.scoc'):null;
    if(!marshal&&existsSync(file+'.scoc'))throw Error('Unexpected checkpoint sidecar');
    renameSync(file+'.scop',out+'.scop');
    if(script)renameSync(file+'.scoc',out+'.scoc');
    else if(existsSync(out+'.scoc'))unlinkSync(out+'.scoc');
    publish(out+'.json',JSON.stringify({schema:1,scope,worldId,characterId,level,slot,save,script}));
    publish(pointer,JSON.stringify({schema:1,scope,slot}));
    if(existsSync(file+'.dds'))unlinkSync(file+'.dds');
    cancel();
    unlinkSync(reply);
    notify({type:'checkpoint',slot,level});
    slot=1-slot;
    last=now;
  }
  function guard(fn){
    return (...args)=>{
      function fail(error){locked=true;try{cancel()}catch{}notify({type:'checkpoint-error',message:error.message});}
      try {return fn(...args)?.catch(fail);}
      catch(error){fail(error);}
    };
  }
  return {welcome:guard(welcome),tick:guard(tick),cancel:guard(cancel)};
}
