import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { surfaceLevels } from '../src/maps.mjs';
import { validPosition } from '../src/world.mjs';

const version = 'STASHPICKUP1';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{32}$/;
const bootEpoch = /^\d{29}$/;
const name = /^[A-Za-z0-9_.-]{1,96}$/;
const uint = /^(?:0|[1-9]\d{0,9})$/;
const decimal = /^-?\d+(?:\.\d+)?$/;
const negative = new Set(['unverified','offline','alife_not_empty','online_not_empty']);
const entry = path => lstatSync(path,{throwIfNoEntry:false});
const matches = (pattern,value) => typeof value === 'string' && pattern.test(value);
const integer = (n,max) => Number.isSafeInteger(n) && n>=0 && n<=max;
const distance = (one,two) => Math.hypot(one.x-two.x,one.y-two.y,one.z-two.z);

function fail(code) { throw Object.assign(Error(code),{code}); }

function directory(path) {
  if (!entry(path)?.isDirectory() || realpathSync(path)!==path) throw Error('Expected a physical private worker directory');
  return path;
}

function workerRoot(root,disposable) {
  if (disposable!==true) throw Error('Stash pickup readback requires a disposable worker');
  root = directory(resolve(root));
  const marker = entry(join(root,'.zonem-host'));
  if (!marker?.isFile() || marker.nlink!==1) throw Error('Expected a provisioned stash pickup worker');
  return root;
}

function read(path,cap) {
  try {
    const stat = entry(path);
    if (!stat) return;
    if (!stat.isFile() || stat.nlink!==1 || stat.size>cap) fail('INVALID_STASH_PICKUP_MAILBOX');
    const bytes = readFileSync(path);
    if (bytes.length<=cap) return bytes.toString('utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error;
  }
}

function removeOwned(path,text) {
  const stat = entry(path);
  if (stat?.isFile() && stat.nlink===1 && stat.size===Buffer.byteLength(text) && read(path,stat.size)===text)
    unlinkSync(path);
}

export function stageStashPickupWorker(root,{disposable}={}) {
  root = workerRoot(root,disposable);
  if (entry(join(root,'.zonem-host.lock'))) throw Error('Stage stash pickup on a stopped private worker');
  const game = join(root,'gamedata'), scripts = join(game,'scripts');
  for (const path of [game,scripts]) {
    if (!entry(path)) mkdirSync(path);
    directory(path);
  }
  const target = join(scripts,'zonem_stash_pickup_worker.script');
  const text = readFileSync(new URL('./stash-pickup-worker.script',import.meta.url),'utf8');
  writeFileSync(target,text,{flag:'wx'});
  return () => {directory(scripts); removeOwned(target,text);};
}

function readPoint(fields,level) {
  if (fields.length!==3 || !fields.every(value=>matches(decimal,value))) fail('INVALID_STASH_PICKUP_REPORT');
  const [x,y,z] = fields.map(Number);
  const point = {level,x,y,z};
  if (!validPosition(point)) fail('INVALID_STASH_PICKUP_REPORT');
  return point;
}

export function parseStashPickupWorkerReply(raw,expected) {
  if (typeof raw!=='string' || !raw.endsWith('\nEND\n')) return;
  const [head,...rows] = raw.slice(0,-5).split('\n');
  const [wire,boot,lease,nonce,worldId,level,containerId,status,...extra] = head.split(' ');
  if (boot!==expected.boot || lease!==expected.lease || nonce!==expected.nonce) return;
  if (raw.length>1024 || wire!==version || worldId!==expected.worldId || level!==expected.level ||
      containerId!==expected.containerId || extra.length) fail('INVALID_STASH_PICKUP_REPORT');
  if (negative.has(status) && rows.length===0) return {status};
  if (status!=='empty' || rows.length!==2) fail('INVALID_STASH_PICKUP_REPORT');
  const alife = rows[0].split(' '), online = rows[1].split(' ');
  if (alife.length!==10 || alife[0]!=='ALIFE' || online.length!==9 || online[0]!=='ONLINE' ||
      !matches(uint,alife[1]) || !integer(Number(alife[1]),65534) || Number(alife[1])!==expected.nativeId ||
      online[1]!==alife[1] || !matches(name,alife[2]) || online[2]!==alife[2] ||
      alife[3]!=='inv_backpack' || online[3]!=='inv_backpack' ||
      !matches(uint,alife[7]) || !integer(Number(alife[7]),4294967294) || !matches(uint,alife[8]) ||
      !integer(Number(alife[8]),65534) || alife[9]!=='0' || online[7]!=='1' || online[8]!=='0')
    fail('INVALID_STASH_PICKUP_REPORT');
  const position = readPoint(alife.slice(4,7),level), livePosition = readPoint(online.slice(4,7),level);
  if (distance(position,expected.position)>0.5 || distance(livePosition,expected.position)>0.5 ||
      distance(position,livePosition)>0.25) fail('INVALID_STASH_PICKUP_REPORT');
  return {status,worldId,level,containerId,nativeId:expected.nativeId,name:alife[2],
    position:{...position,levelVertex:Number(alife[7]),gameVertex:Number(alife[8])},livePosition,
    liveBox:{nativeId:expected.nativeId,section:'inv_backpack',empty:true}};
}

export function openStashPickupWorker(host,{disposable,worldId,level,timeout=5000}={}) {
  if (typeof host?.dir!=='string' || !host.child || !matches(hex,worldId) || !surfaceLevels.includes(level) ||
      !integer(timeout,30000) || timeout===0) throw Error('Stash pickup worker requires a trusted process and scope');
  const dir = directory(resolve(host.dir));
  if (basename(dir)!=='zonem' || basename(dirname(dir))!=='appdata') throw Error('Expected a private worker mailbox');
  const root = workerRoot(dirname(dirname(dir)),disposable);
  directory(join(root,'appdata'));
  const child = host.child;
  const epochFile = join(dir,'worker-epoch.txt'), levelFile = join(dir,'worker-level.txt');
  const boot = /^([0-9]{29})\n$/.exec(read(epochFile,32))?.[1];
  if (!matches(bootEpoch,boot) || read(levelFile,80)!==level+'\n' || child.exitCode!=null || child.signalCode!=null)
    fail('STASH_PICKUP_WORKER_CHANGED');
  const lease = randomUUID().replaceAll('-','');
  const flag = join(dir,'stash-pickup-worker-flag');
  const input = join(dir,'stash-pickup-worker-request.txt'), output = join(dir,'stash-pickup-worker-output.txt');
  if (entry(input)) fail('STASH_PICKUP_WORKER_STALE_REQUEST');
  const enabled = `${version} ${boot} ${lease} ${worldId} ${level}\n`;
  writeFileSync(flag,enabled,{flag:'wx'});
  let active, closing;

  function current() {
    if (closing || host.child!==child || child.exitCode!=null || child.signalCode!=null || read(epochFile,32)!==boot+'\n' ||
        read(levelFile,80)!==level+'\n' || read(flag,192)!==enabled) fail('STASH_PICKUP_WORKER_CHANGED');
  }

  return {
    async inspect(ref,{signal}={}) {
      signal?.throwIfAborted();
      current();
      if (active) fail('STASH_PICKUP_WORKER_BUSY');
      if (ref?.worldId!==worldId || ref.level!==level || !matches(uuid,ref.containerId) || !integer(ref.nativeId,65534) ||
          ref.position?.level!==level || !validPosition(ref.position)) fail('INVALID_STASH_PICKUP_WORKER_REQUEST');
      const nonce = randomUUID().replaceAll('-','');
      const {containerId,nativeId} = ref, position = {...ref.position};
      const expected = {boot,lease,nonce,worldId,level,containerId,nativeId,position};
      const coords = [position.x,position.y,position.z].map(n=>n.toFixed(7));
      const text = [version,boot,lease,nonce,worldId,level,containerId,nativeId,...coords].join(' ')+'\nEND\n';
      writeFileSync(input,text,{flag:'wx'});
      active = (async()=>{
        const until = performance.now()+timeout;
        while (performance.now()<until) {
          signal?.throwIfAborted();
          current();
          const result = parseStashPickupWorkerReply(read(output,1024),expected);
          if (result) {current(); return result;}
          await sleep(45,undefined,{signal});
        }
        fail('STASH_PICKUP_WORKER_TIMEOUT');
      })();
      try { return await active; }
      finally { active = undefined; removeOwned(input,text); }
    },
    close() {
      closing ??= Promise.resolve(active).catch(()=>{}).then(()=>removeOwned(flag,enabled));
      return closing;
    },
  };
}

// Bind both read paths to the same host in workerFor/readApproved. The server
// validator rechecks the authoritative ledger after this second observation.
export function createStashPickupRead({worldId,liveSession,readApproved,workerFor}={}) {
  if (!matches(hex,worldId) || [liveSession,readApproved,workerFor].some(fn=>typeof fn!=='function'))
    throw Error('Stash pickup needs trusted admission, ledger and worker read providers');
  function session(handle) {
    const live = liveSession(handle);
    if (live?.active!==true || !matches(uuid,live.characterId) || !surfaceLevels.includes(live.pose?.level)) fail('STASH_UNAUTHENTICATED');
    return {characterId:live.characterId,run:live.run,id:live.id,level:live.pose.level};
  }
  return async function readPickup(handle,containerId,{signal}={}) {
    signal?.throwIfAborted();
    const scope = session(handle);
    const worker = workerFor(scope.level);
    if (typeof worker?.inspect!=='function') fail('STASH_PICKUP_WORKER_UNAVAILABLE');
    function current() {
      signal?.throwIfAborted();
      const live = session(handle);
      if (Object.keys(scope).some(key=>scope[key]!==live[key])) fail('STASH_UNAUTHENTICATED');
      if (workerFor(scope.level)!==worker) fail('STASH_PICKUP_WORKER_CHANGED');
    }
    const approved = await readApproved(handle,containerId);
    current();
    if (approved?.container?.worldId!==worldId || approved.container.level!==scope.level || approved.container.containerId!==containerId ||
        !integer(approved.nativeId,65534) || approved.position?.level!==scope.level || !validPosition(approved.position) ||
        !Array.isArray(approved.items) || approved.items.length!==0) fail('STASH_PICKUP_NATIVE_UNVERIFIED');
    const native = await worker.inspect({worldId,level:scope.level,containerId,nativeId:approved.nativeId,position:approved.position},{signal});
    current();
    if (native?.status!=='empty' || native.nativeId!==approved.nativeId || native.worldId!==worldId ||
        native.containerId!==containerId || native.level!==scope.level || native.liveBox?.nativeId!==native.nativeId ||
        native.liveBox.section!=='inv_backpack' || native.liveBox.empty!==true) fail('STASH_PICKUP_NATIVE_UNVERIFIED');
    return {...approved,liveBox:native.liveBox};
  };
}
