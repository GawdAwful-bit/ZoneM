import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startBridge } from '../client/bridge.mjs';
import { PLAYTEST, cordonSpawn } from '../src/world.mjs';

test('a delayed burst of rejections places the actor once per wrong prediction', {timeout:15000}, async t => {
  const dir=mkdtempSync(join(tmpdir(),'zonem-moves-'));
  const reports=[], events=[], errors=[];
  let peer;
  const server=createServer(socket=>{
    peer=socket;
    createInterface({input:socket}).on('line',line=>reports.push(JSON.parse(line)));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const bridge=startBridge(dir,{id:'alpha',port:server.address().port,build:PLAYTEST},{
    onEvent:event=>events.push(event),onError:error=>errors.push(error),
  });
  t.after(()=>{
    bridge.stop();
    peer?.destroy();
    server.close();
    rmSync(dir,{recursive:true,force:true});
  });
  async function until(check) {
    for(let i=0;i<400;i++) {
      if(errors.length) throw errors[0];
      if(check()) return;
      await delay(10);
    }
    assert.fail('Timed out waiting for '+check.toString());
  }
  function frame(){
    try { return readFileSync(join(dir,'world.txt'),'utf8').split('\n')[0].split(' ') }
    catch(error) { if(error.code!=='ENOENT') throw error; return [] }
  }
  const pose=cordonSpawn(0);
  async function sample(seq,command,offset=0){
    writeFileSync(join(dir,'actor.txt'),['ZM2',seq,pose.level,pose.x+offset,pose.y,pose.z,command,0,pose.yaw].join(' ')+'\n');
    await until(()=>Number(frame()[3])===seq);
    return frame().slice(1,3);
  }
  async function deliver(msg){
    const start=events.length;
    peer.write(JSON.stringify(msg)+'\n');
    await until(()=>events.slice(start).some(e=>e.type===msg.type));
  }
  const reject=(rejectedSeq,position=pose)=>deliver({type:'correction',pose:position,rejectedSeq});
  await sample(1,0);
  await until(()=>reports.some(r=>r.type==='join'));
  await deliver({type:'welcome',build:PLAYTEST,spawn:pose});
  assert.deepEqual(await sample(2,0),['1','place']);
  await sample(3,1);
  await sample(4,1,15);
  await sample(5,1,16);
  await sample(6,1,17);
  await until(()=>reports.filter(r=>r.type==='move').length===3);
  await reject(4);
  assert.deepEqual(await sample(7,1,18),['2','place']);
  await sample(8,2);
  await sample(9,2,0.1);
  await reject(5);
  assert.deepEqual(await sample(10,2,0.2),['2','idle']);
  await reject(6);
  assert.deepEqual(await sample(11,2,0.3),['2','idle']);
  // A fresh rejection at precisely the same wall must still take effect.
  await reject(9);
  assert.deepEqual(await sample(12,2),['3','place']);
  await sample(13,3);
  await reject(10,{...pose,x:pose.x+0.1});
  assert.deepEqual(await sample(14,3),['4','place']);
  await sample(15,4);
  // Older servers omit sequence information. Keep their corrections intact.
  await reject(undefined);
  assert.deepEqual(await sample(16,4),['5','place']);
});
