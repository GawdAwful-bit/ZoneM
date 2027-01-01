import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const version='STASHCLAIM1';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{32}$/;
const map=/^[a-z0-9_]{1,64}$/;
const section=/^[A-Za-z0-9_.-]{1,96}$/;
const keys=['request','containerId','containerRevision','itemId','itemRevision','section','count','ammo','condition',
  'x','y','z','worldId','level','characterId','epoch','boxNativeId','itemNativeId','operation'];
const seedKeys=['containerId','itemId','boxNativeId'];
const numeric=new Set(['containerRevision','itemRevision','count','ammo','condition','x','y','z','boxNativeId','itemNativeId']);
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const valid=(re,value)=>typeof value==='string' && re.test(value);
const natural=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const same=(fields,a,b)=>fields.every(key=>a?.[key]===b?.[key]);
const saveName=(level,stem)=>typeof stem==='string' && stem.startsWith('zonem_'+level+'_') && hex.test(stem.slice(level.length+7));

function physical(path) {
  assert(stat(path)?.isDirectory() && realpathSync(path)===path,'Expected a physical disposable worker directory');
  return path;
}

function read(path,cap) {
  try {
    const info=stat(path);
    if (!info) return;
    assert(info.isFile() && info.size<=cap,'Unexpected private stash worker mailbox entry');
    return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EACCES','EPERM','EBUSY'].includes(error.code)) throw error;
  }
}

function unlinkOwned(path,text) {
  if (text!==undefined && read(path,Math.max(4096,Buffer.byteLength(text)))===text) unlinkSync(path);
}

function rootOf(root) {
  root=physical(resolve(root));
  assert(stat(join(root,'.zonem-host'))?.isFile(),'Expected a provisioned disposable worker');
  return root;
}

export function stageStashClaimWorker(root,{disposable}={}) {
  assert(disposable===true,'Use an explicitly disposable stash worker');
  root=rootOf(root);
  const gd=join(root,'gamedata'), scripts=join(gd,'scripts');
  for (const path of [gd,scripts]) {
    if (!stat(path)) mkdirSync(path);
    physical(path);
  }
  const files=[
    ['zonem_stash_claim.script',new URL('../dedicated/zonem_stash_claim.script',import.meta.url)],
    ['zonem_stash_claim_worker.script',new URL('./stash-claim-worker.script',import.meta.url)],
  ];
  const owned=[];
  const close=()=>{physical(scripts); for (const [path,text] of owned) unlinkOwned(path,text);};
  try {
    for (const [name,source] of files) {
      const path=join(scripts,name), text=readFileSync(source,'utf8');
      writeFileSync(path,text,{flag:'wx'});
      owned.push([path,text]);
    }
    return close;
  } catch (error) { close(); throw error; }
}

function validCommand(command,scope) {
  return same(['worldId','level','epoch'],command,scope) && valid(uuid,command?.request) &&
    valid(uuid,command.containerId) && valid(uuid,command.itemId) && valid(uuid,command.characterId) &&
    valid(uuid,command.operation) && natural(command.containerRevision,Number.MAX_SAFE_INTEGER-1) &&
    natural(command.itemRevision,Number.MAX_SAFE_INTEGER-1) && valid(section,command.section) &&
    command.count===1 && command.ammo===0 && Number.isFinite(command.condition) && command.condition>=0 && command.condition<=1 &&
    [command.x,command.y,command.z].every(n=>Number.isFinite(n)&&Math.abs(n)<=100000) &&
    natural(command.boxNativeId,65534) && natural(command.itemNativeId,65534) && command.boxNativeId!==command.itemNativeId;
}

function values(fields,object) { return fields.map(key=>object[key]).join(' '); }

export function parseStashClaimWorkerReply(raw,{scope,nonce,op,command}) {
  if (!raw?.endsWith('\nEND\n')) return;
  const [header,...rows]=raw.slice(0,-5).split('\n');
  const [ver,epoch,id,operation,status,...extra]=header.split(' ');
  if (epoch!==scope.epoch || id!==nonce) return;
  assert(ver===version && operation===op && !extra.length && raw.length<=2048,'Invalid stash claim reply header');
  if (status==='unavailable' || status==='pending') {
    assert(rows.length===0 && (status==='unavailable' || op!=='seed'),'Invalid stash claim worker status');
    return {status};
  }
  assert(rows.length===1,'Invalid stash claim worker evidence');
  const [kind,...data]=rows[0].split(' ');
  if (op==='seed' && status==='seeded') {
    const [lot,nativeId,name]=data;
    assert(kind==='ITEM' && data.length===3 && lot===command.itemId && /^(0|[1-9]\d{0,4})$/.test(nativeId) &&
      natural(Number(nativeId),65534) && Number(nativeId)!==command.boxNativeId && valid(section,name),
    'Invalid native seed evidence');
    return {status,itemId:lot,nativeId:Number(nativeId),name};
  }
  assert(op==='observe' && status==='retired' && kind==='PROOF' && data.length===keys.length,'Invalid worker retirement proof');
  assert(keys.every((key,i)=>!numeric.has(key) || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(data[i])),
    'Invalid numeric retirement proof');
  const proof=Object.fromEntries(keys.map((key,i)=>[key,numeric.has(key) ? Number(data[i]) : data[i]]));
  assert(validCommand(proof,scope) && same(keys,proof,command),'Mismatched native retirement proof');
  return {...proof,status};
}

export function claimWorkerManifest(root,level) {
  assert(valid(map,level),'Invalid save level');
  const dir=physical(join(root,'appdata','zonem_saves'));
  const saved=JSON.parse(read(join(dir,`zonem-${level}.json`),4096));
  assert(saved.version===1 && saved.level===level && saveName(level,saved.stem),'Invalid committed worker save');
  for (const [record,extension] of [[saved,'.scop'],[saved.companion,'.scoc']]) {
    const info=stat(join(dir,saved.stem+extension));
    assert(record && /^[a-f0-9]{64}$/.test(record.sha256 ?? '') && natural(record.size) && record.size>0 &&
      info?.isFile() && info.size===record.size,'Missing verified native worker checkpoint or marshal sidecar');
  }
  return {stem:saved.stem,sha256:saved.sha256,companion:saved.companion};
}

export function openStashClaimWorker(host,{root,worldId,level,disposable,authorize,approveSeed,signal,timeout=3000}={}) {
  assert(disposable===true && valid(hex,worldId) && valid(map,level) && typeof authorize==='function' &&
    (approveSeed===undefined || typeof approveSeed==='function') && natural(timeout,15000) && timeout>0 &&
    host?.child && typeof host.snapshot==='function','Invalid private stash claim worker options');
  root=rootOf(root);
  const dir=physical(join(root,'appdata','zonem'));
  assert.equal(realpathSync(host.dir),dir,'Worker channel is outside the disposable root');
  const scope={worldId,level,epoch:randomUUID()};
  const flag=join(dir,'stash-claim-worker.flag'), permit=join(dir,'stash-claim-worker.permit');
  const input=join(dir,'stash-claim-worker.command'), output=join(dir,'stash-claim-worker.output');
  const enabled=[version,scope.epoch,worldId,level,approveSeed ? 'fixture' : 'claim'].join(' ')+'\n';
  assert(![input,output,permit].some(path=>stat(path)),'Stale private stash claim mailbox');
  writeFileSync(flag,enabled,{flag:'wx'});
  let busy=false, closed=false, observed, lastReply;

  function current() {
    signal?.throwIfAborted();
    assert(!closed && host.child.exitCode==null && host.child.signalCode==null && read(flag,256)===enabled,
      'Existing trusted stash worker is unavailable');
  }

  async function send(op,command) {
    current();
    assert(!busy,'Another stash worker command is active');
    const seeding=op==='seed';
    assert(seeding ? approveSeed && valid(uuid,command?.containerId) && valid(uuid,command.itemId) &&
      natural(command.boxNativeId,65534) : validCommand(command,scope),'Invalid private stash worker command');
    const nonce=randomUUID().replaceAll('-','');
    const line=[version,scope.epoch,nonce,op,values(seeding?seedKeys:keys,command)].join(' ')+'\nEND\n';
    const writePermit=op==='retire' || seeding;
    if (writePermit && (seeding ? approveSeed(command) : authorize(command))!==true)
      throw Error('Private stash worker command is unauthorized');
    busy=true;
    let hasPermit=false, issued=false;
    try {
      if (writePermit) {writeFileSync(permit,line,{flag:'wx'}); hasPermit=true;}
      writeFileSync(input,line,{flag:'wx'});
      issued=true;
      const deadline=performance.now()+timeout;
      while (performance.now()<deadline) {
        current();
        const raw=read(output,2048);
        const reply=parseStashClaimWorkerReply(raw,{scope,nonce,op,command});
        if (reply) {lastReply=raw; return reply;}
        await delay(40,undefined,{signal});
      }
      throw Error('Timed out waiting for stash worker '+op);
    } finally {
      try {if (issued) unlinkOwned(input,line);}
      finally {try {if (hasPermit) unlinkOwned(permit,line);} finally {busy=false;}}
    }
  }

  return {
    epoch:scope.epoch,
    async seed(command) {return send('seed',command);},
    async retire(command) {
      observed=undefined;
      return (await send('retire',command)).status;
    },
    async observe(command) {
      const report=await send('observe',command);
      observed=report.status==='retired' ? report : undefined;
      return observed;
    },
    async snapshot(command) {
      current();
      assert(!busy && validCommand(command,scope) && same(keys,command,observed),
        'Stash checkpoint requires proven retirement of the same item');
      busy=true;
      try {
        const save=await host.snapshot();
        current();
        const verified=claimWorkerManifest(root,level);
        assert.equal(save?.stem,verified.stem,'Snapshot was not published to the worker save manifest');
        return verified;
      } finally {busy=false;}
    },
    close() {
      assert(!busy,'Stash worker operation is still active');
      closed=true;
      unlinkOwned(flag,enabled);
      unlinkOwned(output,lastReply);
    },
  };
}
