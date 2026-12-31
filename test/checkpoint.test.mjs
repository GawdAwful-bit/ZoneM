import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {playerCheckpoints} from '../client/checkpoint.mjs';
import {createResumeMarker,selectNativeResume} from '../launcher/controller.mjs';

async function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'zonem-native-'));
  t.after(()=>rmSync(root,{force:true,recursive:true,maxRetries:4}));
  const dir=join(root,'appdata/zonem'),saves=join(root,'appdata/zonem_saves');
  for(const path of [dir,saves])mkdirSync(path,{recursive:true});
  const scope='a'.repeat(64);
  const resume={level:'l01_escape',characterId:randomUUID(),worldId:'c'.repeat(32)};
  const events=[];
  const marker=createResumeMarker(root,scope,null,null);
  const writer=playerCheckpoints(dir,marker,m=>events.push(m));
  const message={...resume,resume,spawn:{level:resume.level}};
  await writer.welcome(message);
  const request=join(dir,'player-checkpoint.txt');
  function save(n){
    writer.tick(resume.level,true);
    const stem=readFileSync(request,'utf8').trim().split(' ')[2];
    writeFileSync(join(saves,stem+'.scop'),'native-'+n);
    writeFileSync(join(saves,stem+'.scoc'),'marshal-'+n);
    writeFileSync(join(dir,'player-saved.txt'),stem+' marshal\n');
    writer.tick(resume.level);
  }
  return {writer,events,save,request,message,saves,resume,load:()=>selectNativeResume(root,scope,resume)};
}

test('bridge and launcher alternate verified native generations across reconnects',async t=>{
  const f=await fixture(t);
  for(let n=0;n<3;n++){
    f.save(n);
    assert.equal(f.events.at(-1).type,'checkpoint',JSON.stringify(f.events));
    const loaded=await f.load();
    assert.ok(loaded);
    assert.equal(readFileSync(join(f.saves,loaded.name+'.scop'),'utf8'),'native-'+n);
    assert.equal(f.events.at(-1).slot,n%2);
    await f.writer.welcome(f.message);
  }
});

test('invalid native reply does not replace the last good checkpoint',async t=>{
  const f=await fixture(t);
  f.save(1);
  const previous=await f.load();
  f.writer.tick(f.resume.level,true);
  writeFileSync(join(f.request,'../player-saved.txt'),'unrelated native\n');
  f.writer.tick(f.resume.level);
  assert.equal(f.events.at(-1).type,'checkpoint-error');
  assert.equal((await f.load()).name,previous.name);
  assert.ok(!existsSync(f.request));
});

test('no persistence for sessions lacking explicit consent or mismatched levels',async t=>{
  const f=await fixture(t);
  f.writer.tick('l02_garbage',true);
  assert.ok(!existsSync(f.request));
  await f.writer.welcome({...f.message,resume:undefined});
  f.writer.tick(f.resume.level,true);
  assert.ok(!existsSync(f.request));
});
