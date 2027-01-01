import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { constants,copyFileSync,lstatSync,mkdirSync,realpathSync,writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname,isAbsolute,join,relative,resolve,sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker,startWorker } from '../dedicated/worker.mjs';
import { openInventory } from '../src/inventory.mjs';
import { createPopulation } from '../src/population.mjs';
import { startServer } from '../src/server.mjs';
import { PLAYTEST } from '../src/world.mjs';
import { copyStashPickupCheckpoint,fingerprintPickupArtifact,verifyStashPickupPlacementLedger } from './stash-pickup-preflight.mjs';
import { parseStashReturnReply,verifyStashPickupReturnInput } from './stash-pickup-return.mjs';
import { auditReturnedInventory,readReturnLedgerFile,stageReturnLedgerAudit } from './stash-return-ledger-native.mjs';

const privateRoot=fileURLToPath(new URL('../.local/',import.meta.url));
const level='l01_escape', section='itm_backpack', host='127.0.0.1';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const epoch=/^\d{29}$/;
const hash=/^[a-f0-9]{32}$/;
const stem=/^zonem_l01_escape_[a-f0-9]{32}$/;
const name=/^[A-Za-z0-9_.-]{1,96}$/;
const entry=path=>lstatSync(path,{throwIfNoEntry:false});
const json=(path,limit=32768)=>JSON.parse(readReturnLedgerFile(path,limit));
const same=(keys,a,b)=>!!a && !!b && keys.every(key=>a[key]===b[key]);
const nativeKeys=['actor','box','id','name','section','before','after','origin'];
const contains=(base,path)=>{
  const rel=relative(base,path);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
};

function directory(path) {
  assert(contains(privateRoot,path) && entry(path)?.isDirectory() && realpathSync(path)===path,'Expected a physical private directory under .local');
  return path;
}

export function readStashReturnEvidence(input) {
  const run=directory(resolve(input)), worker=directory(join(run,'worker'));
  assert(!entry(join(worker,'.zonem-host.lock')),'Stop the native return worker before reading its checkpoint');
  const report=json(join(run,'stash-pickup-return.json'));
  assert(report?.ok===true && report.sourceVerified===true && uuid.test(report.operation) && stem.test(report.sourceStem) &&
    stem.test(report.coldStem) && Array.isArray(report.returnCheckpoints) && report.returnCheckpoints.length===2 &&
    report.returnCheckpoints.every(value=>stem.test(value)) && new Set([report.sourceStem,report.coldStem,...report.returnCheckpoints]).size===4,
  'Expected a completed native return with two retirement checkpoints and a cold restore');
  const preflight=json(join(directory(resolve(report.source)),'stash-pickup-preflight.json'));
  const placementRoot=directory(resolve(preflight.source));
  const proof=verifyStashPickupReturnInput(preflight,json(join(placementRoot,'stash-place-native-report.json')));
  assert.deepEqual(report.proof,proof);
  const authorization=json(join(run,'return-authorization.json'));
  assert.deepEqual(authorization,{operation:report.operation,worldId:proof.container.worldId,containerId:proof.container.containerId,
    boxNativeId:proof.nativeId,backpackDebit:proof.backpackId,section});

  const io=directory(join(worker,'appdata','zonem'));
  const coldBoot=readReturnLedgerFile(join(io,'worker-epoch.txt'),32)?.trim();
  assert(epoch.test(coldBoot) && readReturnLedgerFile(join(io,'worker-level.txt'),80)===level+'\n');
  const raw=readReturnLedgerFile(join(io,'stash-pickup-return-output.txt'),768);
  const [wire,_boot,lease,challenge]=raw?.split(' ')??[];
  assert(wire==='STASHRETURN1' && epoch.test(_boot) && hash.test(lease) && hash.test(challenge),'Missing retained native cold audit');
  const cold=parseStashReturnReply(raw,{boot:coldBoot,lease,challenge,operation:report.operation,nativeId:proof.nativeId});
  assert(cold?.status==='verified' && cold.origin!==coldBoot && cold.section===section && report.returned?.status==='verified' &&
    report.replay?.status==='replayed' && same(nativeKeys,cold,report.returned) && same(nativeKeys,cold,report.replay),
  'The retained native cold audit and replay do not identify the original returned backpack');

  const saves=directory(join(worker,'appdata','zonem_saves'));
  const manifest=json(join(saves,`zonem-${level}.json`),8192);
  assert(manifest.level===level && stem.test(manifest.stem) && manifest.companion &&
    (manifest.stem===report.coldStem || manifest.previous?.stem===report.coldStem),
  'The audited cold generation is outside the retained worker checkpoints');
  const worldPath=join(placementRoot,'world.sqlite');
  assert(!['-wal','-shm','-journal'].some(suffix=>entry(worldPath+suffix)),'Use the closed standalone original placement ledger');
  return {run,worker,placementRoot,worldPath,proof,operation:report.operation,cold,coldBoot,coldStem:report.coldStem,manifest,saves};
}

async function verifyColdFiles(evidence) {
  const {manifest,saves,coldStem}=evidence;
  for (const generation of [manifest,manifest.stem===coldStem ? undefined : manifest.previous].filter(Boolean)) {
    assert(generation.level===level && stem.test(generation.stem) && generation.companion,'The recorded return needs the native and Marshal pair');
    for (const [extension,part] of [['.scop',generation],['.scoc',generation.companion]]) {
      assert.deepEqual(await fingerprintPickupArtifact(join(saves,generation.stem+extension),512*1024*1024),
        {size:part.size,sha256:part.sha256},'Retained cold return checkpoint checksum mismatch');
    }
  }
}

function verifyInventory(evidence,observed) {
  assert(observed?.status==='observed' && observed.operation===evidence.operation && epoch.test(observed.boot) &&
    observed.boot!==evidence.coldBoot && observed.boot!==observed.origin && same(nativeKeys,evidence.cold,observed) &&
    observed.section===section && observed.count===1 && observed.ammo===0 && observed.after===observed.before+1 &&
    Number.isFinite(observed.condition) && observed.condition>=0 && observed.condition<=1 && Number.isFinite(observed.alifeCondition) &&
    observed.alifeCondition>=0 && observed.alifeCondition<=1 && Math.abs(observed.condition-observed.alifeCondition)<=0.00001,
  'Credit requires a new cold observation of the exact returned native backpack and its condition');
}

// One test-world settlement, with the existing inventory grant and its
// immutable provenance in the same writer transaction.
export function openStashReturnLedger(db,{disposable,evidence}={}) {
  const {proof,operation,cold,coldStem}=evidence ?? {};
  assert(disposable===true && uuid.test(operation) && uuid.test(proof?.backpackId) && stem.test(coldStem) &&
    cold?.box===proof.nativeId && uuid.test(proof.container.containerId) && hash.test(proof.container.worldId),
  'Open stock return settlement only on a private, verified placement copy');
  const inventory=openInventory(db,{isStockSection:value=>value===section});
  db.exec(`CREATE TABLE IF NOT EXISTS test_native_stash_returns (
    operation TEXT PRIMARY KEY, container_id TEXT NOT NULL UNIQUE REFERENCES test_native_stashes(id),
    debit TEXT NOT NULL UNIQUE REFERENCES inventory_items(id), lot TEXT NOT NULL UNIQUE REFERENCES inventory_items(id),
    character_id TEXT NOT NULL REFERENCES characters(character_id), proof TEXT NOT NULL,
    audit_boot TEXT NOT NULL, result TEXT NOT NULL
  ) STRICT`);
  const receipt=db.prepare('SELECT * FROM test_native_stash_returns WHERE operation=? OR container_id=? OR debit=?');
  const insert=db.prepare('INSERT INTO test_native_stash_returns VALUES (?,?,?,?,?,?,?,?)');
  const recipient=db.prepare(`SELECT s.character_id,c.player,c.level,c.x,c.y,c.z FROM test_native_stashes s
    JOIN characters c ON c.character_id=s.character_id WHERE s.id=?`);
  const retired=db.prepare('SELECT 1 FROM test_native_stash_returns WHERE container_id=?');
  return {
    retired: containerId=>!!retired.get(containerId),
    settle(observed) {
      verifyInventory(evidence,observed);
      assert(!db.isTransaction,'Stock return requires a separate committed ledger transaction');
      const {containerId}=proof.container;
      db.exec('BEGIN IMMEDIATE');
      try {
        assert.equal(verifyStashPickupPlacementLedger(db,proof).backpackId,proof.backpackId);
        const owner=recipient.get(containerId);
        const stock={section,count:1,ammo:0,condition:observed.condition};
        const facts=JSON.stringify({worldId:proof.container.worldId,containerId,debit:proof.backpackId,coldStem,cold,stock});
        const old=receipt.all(operation,containerId,proof.backpackId);
        let result;
        if (old.length) {
          const [row]=old;
          assert(old.length===1 && row.operation===operation && row.container_id===containerId && row.debit===proof.backpackId &&
            row.lot===operation && row.character_id===owner.character_id && row.proof===facts,'Conflicting stock backpack return');
          result={...JSON.parse(row.result),replayed:true};
        } else {
          const grant=inventory.grant(owner.character_id,operation,stock);
          assert(!grant.replayed,'Returned lot ID was already in use');
          const saved={operation,containerId,characterId:owner.character_id,player:owner.player,
            pose:{level:owner.level,x:owner.x,y:owner.y,z:owner.z},item:grant.item};
          insert.run(operation,containerId,proof.backpackId,grant.item.id,owner.character_id,facts,observed.boot,JSON.stringify(saved));
          result={...saved,replayed:false};
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {db.exec('ROLLBACK');throw error;}
    },
  };
}

async function waitFor(get,label,timeout,signal) {
  const end=performance.now()+timeout;
  while(performance.now()<end) {
    signal?.throwIfAborted();
    const value=get();
    if(value) return value;
    await sleep(35,undefined,{signal});
  }
  throw Error('Timed out waiting for '+label);
}

async function joinPeer(server,id,secret,run,pose,signal) {
  const socket=net.connect({host,port:server.port}), frames=[];
  let problem, seq=0;
  socket.on('error',error=>{problem=error;});
  const closed=new Promise(resolve=>socket.once('close',resolve));
  createInterface({input:socket,crlfDelay:Infinity}).on('line',line=>{
    try {frames.push(JSON.parse(line));} catch(error) {problem=error;}
    if(frames.length>512) frames.shift();
  });
  const send=payload=>socket.write(JSON.stringify(payload)+'\n');
  const next=(kind,check=()=>true)=>waitFor(()=>{
    if(problem) throw problem;
    if(socket.destroyed) throw Error('Private gear peer disconnected');
    const i=frames.findIndex(frame=>frame.type===kind && check(frame));
    if(i>=0) return frames.splice(i,1)[0];
  },kind,4500,signal);
  const close=async()=>{socket.destroy();await closed;};
  try {
    send({type:'join',v:1,id,token:secret,build:PLAYTEST,...pose,liveWorld:true,run});
    const welcome=await next('welcome');
    return {welcome,close,async scene(received=[]) {
      send({type:'scene',seq:seq++,restored:true,inventory:{weapon:'wpn_pm',hp:1,loaded:8,reserve:0},actions:[],received});
      return next('scene');
    }};
  } catch(error) {await close();throw error;}
}

// A native worker is the trusted physical inventory. The test sockets only
// exercise ordinary gear offer and acknowledgement in that audited run.
export async function proveStashReturnGear({dbPath,evidence,observed,signal}) {
  let data,server,peer;
  const token=randomBytes(32).toString('hex'), rivalToken=randomBytes(32).toString('hex');
  const run=observed.boot;
  const rival='stash-return-fixture-rival';
  function commit() {
    const db=new DatabaseSync(dbPath);
    try {return openStashReturnLedger(db,{disposable:true,evidence}).settle(observed);}
    finally {db.close();}
  }
  async function boot() {
    server=await startServer({host,port:0,accounts:{[data.player]:token,[rival]:rivalToken},dbPath,playtest:true});
  }
  async function close() {
    try {await peer?.close();} finally {peer=undefined; await server?.close(); server=undefined;}
  }
  async function connect(id=data.player,secret=token) {
    peer=await joinPeer(server,id,secret,run,data.pose,signal);
    if(id===data.player) assert.equal(peer.welcome.characterId,data.characterId);
    else assert.notEqual(peer.welcome.characterId,data.characterId);
  }
  const offered=frame=>frame.rewards.filter(row=>row.id===data.item.id);
  try {
    data=commit();
    assert(!data.replayed && data.player!==rival,'The trial requires a fresh private ledger and a distinct rival');
    await boot();
    await connect(rival,rivalToken);
    assert.deepEqual(offered(await peer.scene([data.item.id])),[]);
    await peer.close(); peer=undefined;
    await connect();
    const [first]=offered(await peer.scene());
    assert.deepEqual(first,{id:data.item.id,section,count:1,ammo:0,condition:observed.condition});
    await close();

    assert.deepEqual(commit(),{...data,replayed:true});
    await boot(); await connect();
    assert.deepEqual(offered(await peer.scene()),[first]);
    assert.deepEqual(offered(await peer.scene([first.id])),[]);
    await close();

    assert.deepEqual(commit(),{...data,replayed:true});
    await boot(); await connect();
    assert.deepEqual(offered(await peer.scene()),[]);
    await close();
    const db=new DatabaseSync(dbPath);
    try {
      assert.deepEqual({...db.prepare('SELECT item_id,character_id,run FROM projected_items WHERE item_id=?').get(data.item.id)},
        {item_id:data.item.id,character_id:data.characterId,run});
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM test_native_stash_returns').get().count,1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_items WHERE id=? AND owner=?').get(data.item.id,data.characterId).count,1);
      assert.equal(db.prepare('SELECT units FROM inventory_consumption WHERE item_id=?').get(evidence.proof.backpackId).units,1);
      assert.equal(db.prepare('SELECT 1 FROM loot_receipts WHERE id=?').get(data.item.id),undefined);
    } finally {db.close();}
    return {receipt:data,gear:first,run,restartBeforeAck:true,restartAfterAck:true};
  } finally {await close();}
}

export async function runStashReturnLedger({live,input,game,destination}={}, {signal,progress=()=>{}}={}) {
  assert(live===true && input && game && destination,'Use --live RETURN_RUN MATCHING_STOPPED_GAME NEW_RUN_DIRECTORY');
  const evidence=readStashReturnEvidence(input);
  const stock=directory(resolve(game)), target=resolve(destination), worker=join(target,'worker');
  directory(dirname(target));
  assert(!entry(target) && !entry(join(stock,'.zonem-host.lock')) &&
    [evidence.run,evidence.placementRoot,stock].every(path=>!contains(path,target)) &&
    !contains(evidence.run,stock) && !contains(stock,evidence.run) &&
    !contains(evidence.placementRoot,stock) && !contains(stock,evidence.placementRoot),'Use a fresh private output and a separate stopped Game');
  const exe=join('bin','AnomalyDX11.exe');
  assert.deepEqual(await fingerprintPickupArtifact(join(evidence.worker,exe),128*1024*1024,{unique:false,signal}),
    await fingerprintPickupArtifact(join(stock,exe),128*1024*1024,{unique:false,signal}),'Engine differs from the native return worker');
  const ledgerDigest=await fingerprintPickupArtifact(evidence.worldPath,32*1024*1024,{signal});
  signal?.throwIfAborted();
  mkdirSync(target,{mode:0o700});
  const report={ok:false,source:evidence.run,originalColdBoot:evidence.coldBoot,originalReceipt:evidence.cold};
  let native,uninstall,copied,failure;
  const errors=[];
  const clean=async fn=>{try {await fn();}catch(error){errors.push(error);}};
  try {
    const dbPath=join(target,'world.sqlite');
    copyFileSync(evidence.worldPath,dbPath,constants.COPYFILE_EXCL);
    assert.deepEqual(await fingerprintPickupArtifact(dbPath,32*1024*1024,{signal}),ledgerDigest);
    assert.equal(provisionWorker(stock,worker),worker);
    uninstall=stageReturnLedgerAudit(worker);
    copied=await copyStashPickupCheckpoint(evidence.worker,worker,{signal});
    assert.equal(copied.stem,evidence.manifest.stem);
    native=await startWorker(worker,{level,persist:true,recoverReceipts:({checkpoint})=>checkpoint?.stem===copied.stem && checkpoint.marshaled===true});
    const population=createPopulation(level);
    let seen=false;
    await waitFor(()=>{
      assert(native.child.exitCode==null && native.child.signalCode==null, 'Cold return worker exited before audit');
      if (!population.ingest(readReturnLedgerFile(join(native.dir,'population-out.txt'),2*1024*1024),performance.now())) return;
      if (seen) return true;
      seen=true;
    },'cold return worker frames',90000,signal);
    report.native=await auditReturnedInventory(native,{...evidence,worker,signal});
    progress('Cold worker reverified the returned backpack, box absence and exact item condition');
    report.ledger=await proveStashReturnGear({dbPath,evidence,observed:report.native,signal});
    progress('One returned lot survived reconnect and server restarts through ordinary acknowledgement');
  } catch(error) {failure=error;report.failure=error.message;}
  finally {
    await clean(()=>native?.stop());
    if (!errors.length) await clean(()=>uninstall?.());
    await clean(async()=>{
      await copied?.verifySource();
      assert.deepEqual(await fingerprintPickupArtifact(evidence.worldPath,32*1024*1024),ledgerDigest,'Original placement ledger changed');
    });
    report.ok=!failure && !errors.length;
    if (errors.length) report.cleanupErrors=errors.map(error=>error.message);
    writeFileSync(join(target,'stash-return-ledger.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  }
  if (errors.length) throw new AggregateError([...(failure?[failure]:[]),...errors],'Private return ledger trial or cleanup failed');
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const {values,positionals}=parseArgs({options:{live:{type:'boolean'},verify:{type:'boolean'}},allowPositionals:true});
  if (values.verify && !values.live && positionals.length===1) {
    const evidence=readStashReturnEvidence(positionals[0]);
    await verifyColdFiles(evidence);
    console.log(`Verified retained cold return and save pairs for ${evidence.cold.section}. Native condition audit remains required.`);
  } else {
    if (!values.live || values.verify || positionals.length!==3) throw Error('Use --verify RETURN_RUN or --live RETURN_RUN MATCHING_STOPPED_GAME NEW_RUN_DIRECTORY');
    const [input,game,destination]=positionals;
    const control=new AbortController();
    const cancel=()=>control.abort(Error('Return ledger proof interrupted'));
    process.on('SIGINT',cancel); process.on('SIGTERM',cancel);
    try {await runStashReturnLedger({live:true,input,game,destination},{signal:control.signal,progress:console.log});}
    finally {process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
  }
}
