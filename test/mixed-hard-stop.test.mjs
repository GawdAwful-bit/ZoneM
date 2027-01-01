import assert from 'node:assert/strict';
import { EventEmitter,once } from 'node:events';
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join,resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { createMixedHardStop,inspectMixedWorkerCheckpoint } from '../harness/mixed-hard-stop.mjs';
import { cordonSpawn,PLAYTEST } from '../src/world.mjs';

const levels=['l01_escape','l02_garbage'];
const id='alpha';
const token='ab'.repeat(32);
const serverURL=new URL('../src/server.mjs',import.meta.url).href;

async function until(label,fn) {
  const deadline=performance.now()+6000;
  while (performance.now()<deadline) {
    const result=fn();
    if (result) return result;
    await sleep(15);
  }
  throw Error('Timed out waiting for '+label);
}

async function fixture(t,{ omitSave } = {}) {
  const temp=resolve('.local','temp98');
  mkdirSync(temp,{ recursive: true });
  const work=mkdtempSync(join(temp,'mixed-hard-stop-test-'));
  const root=join(work,'private-server');
  const database=join(root,'data','world.sqlite');
  const workers=Object.fromEntries(levels.map((level)=>[level,join(work,'mixed-crash-workers',level)]));
  mkdirSync(join(root,'data'),{ recursive: true });
  for (const path of Object.values(workers)) {
    mkdirSync(path,{ recursive: true });
    writeFileSync(join(path,'.zonem-host'),'fixture');
  }
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const { port }=listener.address();
  await new Promise((done)=>listener.close(done));
  const { cert,key }=createCertificate('127.0.0.1');
  const config={ host:'127.0.0.1',port,database,persistCharacters:true,persistSimulation:true,additionalWorkers:{},
    simulationGame:workers[levels[0]],garbageGame:workers[levels[1]],accounts:join(root,'accounts.json'),
    log:join(root,'test.log'),tlsKey:join(root,'key.pem'),tlsCert:join(root,'cert.pem') };
  writeFileSync(config.tlsKey,key);
  writeFileSync(config.tlsCert,cert);
  writeFileSync(config.accounts,JSON.stringify({ [id]:token }));
  // The loader must replace this file in the child. Native process handles
  // are simulated in the parent only, so no executable runs for a worker.
  writeFileSync(join(root,'worker.mjs'),"throw Error('Worker IPC hook was not applied');");
  writeFileSync(join(root,'server.mjs'),`
    import { readFileSync } from 'node:fs';
    import { startServer } from ${JSON.stringify(serverURL)};
    export const loadConfig=()=>${'('+JSON.stringify(config)+')'};
    export async function run() {
      const { startWorker }=await import('./worker.mjs');
      const options=loadConfig();
      const workers=await Promise.all([
        startWorker(options.simulationGame,{level:'l01_escape',persist:true}),
        startWorker(options.garbageGame,{level:'l02_garbage',persist:true}),
      ]);
      const server=await startServer({
        host:options.host,port:options.port,dbPath:options.database,playtest:true,persistCharacters:true,
        accounts:JSON.parse(readFileSync(options.accounts,'utf8')),
        transport:{cert:readFileSync(options.tlsCert),key:readFileSync(options.tlsKey)},
      });
      return {server,async stop(){await server.close(); await Promise.all(workers.map(worker=>worker.stop()));}};
    }
  `);
  let generation=0;
  const history=[],peers=[],evidence={};
  async function nativeStart(path,{ level }) {
    const count=++generation;
    const child=Object.assign(new EventEmitter(),{ exitCode:null,signalCode:null,pid:100+count });
    const dir=join(path,'appdata','zonem');
    mkdirSync(dir,{ recursive:true });
    writeFileSync(join(dir,'worker-epoch.txt'),String(count).padStart(29,'0')+'\n');
    history.push({ action:'start',level,count,checkpoint:inspectMixedWorkerCheckpoint(path,level) });
    return {
      dir,child,
      async stop() {
        assert.equal(child.exitCode,null,'The same native fixture stopped twice');
        child.exitCode=0;
        child.emit('close',0,null);
        history.push({ action:'stop',level,count });
        if (level === omitSave) return;
        const stem='zonem_'+level+'_'+count.toString(16).padStart(32,'0');
        const saves=join(path,'appdata','zonem_saves');
        mkdirSync(saves,{ recursive:true });
        writeFileSync(join(saves,stem+'.scop'),'save');
        writeFileSync(join(saves,'zonem-'+level+'.json'),JSON.stringify({
          version:1,level,stem,size:4,sha256:'a'.repeat(64),companion:null,
        }));
      },
    };
  }
  const controller=createMixedHardStop({
    disposable:true,root,workers,database,port,ids:[id,'bravo'],
    observerIds:[id],nativeStart,evidence,
  });
  t.after(async ()=>{
    for (const peer of peers) peer.socket.close();
    await controller.close();
    rmSync(work,{ recursive:true,force:true,maxRetries:3 });
  });
  function joinPeer(account,point=cordonSpawn(0)) {
    const peer={};
    peer.socket=connect({ host:config.host,port,id:account,token,build:PLAYTEST,caPem:cert },point,
      (frame)=>{ if (frame.type==='welcome') peer.welcome=frame; if (frame.type==='state') peer.state=frame; },
      ()=>{ peer.disconnected=true; });
    peers.push(peer);
    return peer;
  }
  writeFileSync(config.accounts,JSON.stringify({ [id]:token,bravo:token }));
  return { controller,joinPeer,history,evidence,database };
}

test('forces the real owned controller and relaunches with two sealed worker checkpoints',async (t)=>{
  const { controller,joinPeer,history,evidence,database }=await fixture(t);
  const first=await controller.start();
  const [alpha,bravo]=['alpha','bravo'].map((id)=>joinPeer(id));
  await until('both authenticated test welcomes',()=>alpha.welcome && bravo.welcome && first.stats().online===2);
  const moved={...alpha.welcome.spawn,x:alpha.welcome.spawn.x+0.35,yaw:0.25};
  alpha.socket.send({type:'move',seq:1,...moved});
  await until('accepted pose',()=>alpha.state?.ack===1);
  const reader=new DatabaseSync(database,{readOnly:true});
  try {
    const row=reader.prepare("SELECT x,yaw FROM characters WHERE player='alpha'");
    await until('the periodic pose checkpoint',()=>row.get()?.x===moved.x && row.get()?.yaw===moved.yaw);
  } finally { reader.close(); }
  const worldId=alpha.welcome.worldId;
  const replacement=await controller.restart({ worldId });
  assert.notEqual(first,replacement);
  assert.equal(first.getPlayers().length,0);
  await until('old sockets closed',()=>alpha.disconnected && bravo.disconnected);
  const recovered=['alpha','bravo'].map(id=>joinPeer(id,{ ...cordonSpawn(0),x: 100 }));
  await until('fresh welcomes',()=>recovered.every(peer=>peer.welcome));
  for (const peer of recovered) controller.verifyWelcome(peer.welcome);
  assert.deepEqual(recovered[0].welcome.spawn,moved);
  assert.deepEqual(evidence.verifiedWelcomes,{ alpha:true,bravo:true });
  assert.throws(()=>controller.verifyWelcome({ ...recovered[0].welcome,worldId:'a'.repeat(32) }),/another world/);
  assert.equal(evidence.controllers.length,2);
  assert.equal(evidence.hardExit.signal,'SIGKILL');
  assert(evidence.workerCheckpoints.every(({ before,after })=>before.status==='missing-manifest' && after.status==='present'));
  assert(history.filter(({ action })=>action==='start').slice(2).every(({ checkpoint })=>checkpoint.status==='present'));
});

test('refuses startup with missing worker checkpoint evidence after the real controller exit',async (t)=>{
  const { controller,joinPeer,evidence,history }=await fixture(t,{ omitSave:levels[1] });
  await controller.start();
  const peers=['alpha','bravo'].map((id)=>joinPeer(id));
  await until('test players',()=>peers.every(peer=>peer.welcome));
  await assert.rejects(controller.restart({ worldId:peers[0].welcome.worldId }),/MIXED_CRASH_MISSING_WORKER_CHECKPOINT.*missing-manifest/);
  assert.deepEqual(evidence.refusal,{ code:'MIXED_CRASH_MISSING_WORKER_CHECKPOINT',level:levels[1],reason:'missing-manifest' });
  assert.equal(evidence.controllers.length,1);
  assert.equal(history.filter(({ action })=>action==='stop').length,2);
});
