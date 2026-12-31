import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer, ownerControls } from '../src/server.mjs';
import { startBridge } from '../client/bridge.mjs';
import { cordonSpawn, PLAYTEST } from '../src/world.mjs';
import { startAdmin, adminCommand } from '../dedicated/admin.mjs';

const items = JSON.parse(readFileSync(new URL('../dedicated/admin-items.json',import.meta.url)));
test('control authority is tied to an active player and the exact outstanding request', () => {
  const p = {pose:{id:'alpha'}, controls:true, sceneReady:true, socket:{write(){}}};
  const other = { ...p, pose:{id:'beta'} };
  const players = new Map([['alpha',p],['beta',other]]);
  const api = ownerControls(players, items, () => false);
  const toggle = {id:'alpha',action:'god',value:'on'};
  assert.equal(ownerControls(players,undefined,()=>false).queue(toggle), false);
  assert.equal(api.queue({...toggle, action:'give',value:'arbitrary_object',count:1}),false);
  assert.equal(api.queue({...toggle, action:'give',value:'medkit',count:11}),false);
  assert.equal(api.queue(toggle),true);
  assert.equal(api.queue(toggle),false);
  assert.equal(api.roster()[0].god,false);
  const msg = {request:p.pendingPower.request,ok:true,noclip:true};
  assert.equal(api.confirm(other,msg),false);
  assert.equal(api.confirm(p,{...msg,request:randomUUID()}),false);
  assert.equal(api.confirm(p,msg),true);
  assert.equal(api.confirm(p,msg),false);
  assert.equal(api.roster()[0].god,true);
  assert.equal(api.roster()[0].noclip,false);
  assert.equal(api.roster()[1].god,false);
  p.transfer=true;
  assert.equal(api.queue(toggle),false);
});

test('owner CLI to real TCP bridge gates inventory and collision exceptions on game acknowledgements', async t => {
  const dir=mkdtempSync(join(tmpdir(),'zm-powers-'));
  const id='alpha', token=randomBytes(32).toString('hex');
  const dbPath=join(dir,'test.sqlite');
  const server=await startServer({accounts:{[id]:token}, playtest:true, persistCharacters:true, dbPath,
    adminItems:items, geometry:{allowsMovement:()=>false}, port:0});
  const admin=startAdmin(dir,{bannedFile:join(dir,'banned.json'),onPlaytest:server.onPlaytest,getPlayers:server.getPlayers});
  let bridge, timer, seq=0, error, x=0, position, health=0.33;
  const at=cordonSpawn(0);
  const file=name=>join(dir,name+'.txt');
  const read=name=>existsSync(file(name)) ? readFileSync(file(name),'utf8').trim() : '';
  const wait=async fn=>{
    const start=performance.now();
    while(!fn()){
      if(error) throw error;
      if(performance.now()-start>7000) throw Error('Timeout waiting for '+fn);
      await delay(30);
    }
  };
  t.after(async()=>{
    clearInterval(timer);
    bridge?.stop();
    await admin.close();
    await server.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:2});
  });
  const actor=()=>{
    const command=Number(read('world').split(' ')[1])||0;
    writeFileSync(file('actor'),['ZM2', ++seq, at.level, at.x+x, at.y, at.z, command, 0, at.yaw].join(' ')+'\n');
    const key=read('scene').split(' ')[0];
    if(key) writeFileSync(file('native'),key+' '+seq+' '+health+' wpn_pm 8 0 1 0 0 0 0 0 0\nEND\n');
  };
  actor();
  timer=setInterval(actor,50);
  bridge=startBridge(dir,{id,token,port:server.port,build:PLAYTEST,run:randomUUID()},
    {onError:e=>{error=e;},onEvent:m=>{ if(m.type==='state') position=m.players[0]?.x; }});
  const player=()=>server.getPlayers()[0];
  await wait(()=>player()?.supported);
  const send=async (action,value,count,expected)=>{
    const receipt=await adminCommand(dir,action,id,{value,count});
    assert.equal(receipt.code,'queued');
    await wait(()=>read('mod'));
    const [key,...fields]=read('mod').split(' ');
    assert.deepEqual(fields,expected);
    writeFileSync(file('mod-ack'),key+' ok\n');
    await wait(()=>!read('mod') && player().result!=='Waiting for game');
  };
  await send('god','on',undefined,['1','0','-','0']);
  assert.equal(player().god,true);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    health=0.32;
    await wait(()=>db.prepare('SELECT hp FROM character_vitals').get()?.hp===health);
  } finally { db.close(); }
  await send('give','wpn_ak74',2,['1','0','wpn_ak74','2']);
  assert.match(player().result,/Given 2/);
  await send('noclip','on',undefined,['1','1','-','0']);
  x=0.6;
  await wait(()=>Math.abs(position-at.x-0.6)<0.02);
  await send('noclip','off',undefined,['1','0','-','0']);
  const before=server.stats().rejected;
  x=1;
  await wait(()=>server.stats().rejected>before);
  assert.ok(Math.abs(position-at.x-0.6)<0.02);
  x=0.6;
  await send('god','off',undefined,['0','0','-','0']);
  assert.equal(player().god,false);
  assert.ifError(error);
});
