import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const version='RETURNLEDGER1', prefix='stash-return-ledger-';
const int=/^(?:0|[1-9]\d{0,4})$/;
const decimal=/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const hash=/^[a-f0-9]{32}$/;
const epoch=/^\d{29}$/;
const entry=path=>lstatSync(path,{throwIfNoEntry:false});

export function readReturnLedgerFile(path,limit) {
  try {
    const stat=entry(path);
    if (!stat) return;
    assert(stat.isFile() && stat.nlink===1 && stat.size<=limit,'Unexpected or oversized return ledger evidence');
    const raw=readFileSync(path,'utf8');
    if (Buffer.byteLength(raw)<=limit) return raw;
  } catch (error) {if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error;}
}

export function parseReturnLedgerInventory(raw,{boot,lease,nonce,operation,cold}) {
  if (typeof raw!=='string' || raw.length>1024 || !raw.endsWith('\nEND\n')) return;
  const [header,...rows]=raw.slice(0,-5).split('\n');
  const [ver,e,l,n,id,origin,status,...extra]=header.split(' ');
  if (e!==boot || l!==lease || n!==nonce) return;
  assert(ver===version && !extra.length && id===operation && origin===cold.origin && origin!==boot &&
    epoch.test(boot) && epoch.test(origin) && hash.test(lease) && hash.test(nonce),'Wrong cold inventory audit scope');
  if (status==='unverified' && rows.length===0) return {status};
  const [kind,actor,box,item,name,section,count,ammo,c1,c2,before,after,...rest]=rows[0]?.split(' ')??[];
  const c=Number(c1), offline=Number(c2);
  assert(status==='observed' && rows.length===1 && kind==='ITEM' && rest.length===0 &&
    [actor,box,item,before,after].every(value=>int.test(value) && Number(value)<=65534) &&
    Number(actor)===cold.actor && Number(box)===cold.box && Number(item)===cold.id && name===cold.name &&
    Number(before)===cold.before && Number(after)===cold.after && Number(after)===Number(before)+1 &&
    section==='itm_backpack' && count==='1' && ammo==='0' && decimal.test(c1) && decimal.test(c2) &&
    c>=0 && c<=1 && offline>=0 && offline<=1 && Math.abs(c-offline)<=0.00001,'Incomplete or conflicting cold stock inventory proof');
  return {status,operation,boot,origin,actor:Number(actor),box:Number(box),id:Number(item),name,
    before:Number(before),after:Number(after),section,count:1,ammo:0,condition:c,alifeCondition:offline};
}

function removeOwned(path,content) {
  if (readReturnLedgerFile(path,8192)===content) unlinkSync(path);
}

export function stageReturnLedgerAudit(root) {
  assert(entry(root)?.isDirectory() && realpathSync(root)===root && entry(join(root,'.zonem-host'))?.isFile() &&
    !entry(join(root,'.zonem-host.lock')),'Stage the audit only on a stopped disposable worker');
  const assets=join(root,'gamedata'), scripts=join(assets,'scripts');
  for (const dir of [assets,scripts]) {
    if (!entry(dir)) mkdirSync(dir);
    assert(entry(dir)?.isDirectory() && realpathSync(dir)===dir,'Expected physical worker scripts');
  }
  const target=join(scripts,'zonem_stash_return_ledger.script');
  const source=readFileSync(new URL('./stash-return-ledger.script',import.meta.url),'utf8');
  writeFileSync(target,source,{flag:'wx'});
  return ()=>removeOwned(target,source);
}

export async function auditReturnedInventory(host,{worker,proof,operation,cold,coldBoot,signal}={}) {
  const dir=join(worker,'appdata','zonem');
  assert(host.dir===dir && realpathSync(dir)===dir,'Audit worker does not own the private mailbox');
  const marker=join(dir,'worker-epoch.txt'), level=join(dir,'worker-level.txt');
  const boot=readReturnLedgerFile(marker,32)?.trim();
  assert(epoch.test(boot) && boot!==coldBoot && boot!==cold.origin &&
    readReturnLedgerFile(level,80)==='l01_escape\n','Expected another cold Cordon worker generation');
  const random=()=>randomUUID().replaceAll('-','');
  const lease=random(),nonce=random();
  const [flag,input,output]=['flag','request.txt','output.txt'].map(file=>join(dir,prefix+file));
  const arm=[version,boot,lease,proof.container.worldId,proof.container.containerId,operation,cold.origin].join(' ')+'\n';
  const req=[version,boot,lease,nonce,cold.box,cold.id,cold.name,cold.actor].join(' ')+'\nEND\n';
  signal?.throwIfAborted();
  writeFileSync(flag,arm,{flag:'wx'});
  try {
    writeFileSync(input,req,{flag:'wx'});
    const deadline=performance.now()+30000;
    while (performance.now()<deadline) {
      signal?.throwIfAborted();
      assert(host.child.exitCode==null && host.child.signalCode==null && readReturnLedgerFile(marker,32)===boot+'\n' &&
        readReturnLedgerFile(flag,512)===arm,'Cold return inventory worker changed');
      const result=parseReturnLedgerInventory(readReturnLedgerFile(output,1024),{boot,lease,nonce,operation,cold});
      if (result) {assert.equal(result.status,'observed','Cold worker could not prove the exact returned backpack and condition');return result;}
      await pause(100,undefined,{signal});
    }
    throw Error('Cold return inventory audit timed out before proving the returned backpack');
  } finally {
    removeOwned(input,req);
    removeOwned(flag,arm);
  }
}
