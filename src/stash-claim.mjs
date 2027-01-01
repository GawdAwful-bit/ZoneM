import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { openContainers } from './containers.mjs';
import { isDeliverableStashLot, openStashClaimDelivery } from './persistence.mjs';
import { validPosition } from './world.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const world = /^[a-f0-9]{32}$/;
const map = /^[a-z0-9_]{1,64}$/;
const section = /^[A-Za-z0-9_.-]{1,96}$/;
const stem = /^[a-zA-Z0-9_-]{1,96}$/;
const keys = ['request','containerId','containerRevision','itemId','itemRevision'];
const metadata = ['section','count','ammo','condition'];
const matches = (re,value) => typeof value === 'string' && re.test(value);
const integer = (n,max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n>=0 && n<=max;
const same = (names,a,b) => !!a && !!b && names.every(name => a[name]===b[name]);
const pick = (names,object) => Object.fromEntries(names.map(name=>[name,object[name]]));

function fail(code) { throw Object.assign(Error(code),{code}); }

function request(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length!==keys.length ||
    !keys.every(key=>Object.hasOwn(input,key)) || !matches(uuid,input.request) || !matches(uuid,input.containerId) ||
    !matches(uuid,input.itemId) || !integer(input.containerRevision,Number.MAX_SAFE_INTEGER-1) ||
    !integer(input.itemRevision,Number.MAX_SAFE_INTEGER-1)) fail('INVALID_STASH_CLAIM');
  return pick(keys,input);
}

function write(db,operation) {
  if (db.isTransaction) fail('STASH_CLAIM_TRANSACTION');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// Only the authoritative process constructs these callbacks. The native
// channel already has exclusive custody of the tagged worker box and item.
export function openStashClaims(db,{enabled,worldId,liveSession,readApproved,reachable,nativeFor,deliverable,
  recipientDelivery=false,timeout=5000}={}) {
  if (enabled!==true || !matches(world,worldId) || !integer(timeout,60000) || timeout===0 ||
      typeof recipientDelivery!=='boolean' ||
      [liveSession,readApproved,reachable,nativeFor,deliverable].some(fn=>typeof fn!=='function'))
    throw Error('Stash claims require a trusted session, worker and delivery policy');
  if (db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value!==worldId)
    throw Error('Stash claims require the admitted world database');
  const delivery=recipientDelivery ? openStashClaimDelivery(db) : undefined;
  db.exec(`CREATE TABLE IF NOT EXISTS stash_claims (
    character_id TEXT NOT NULL REFERENCES characters(character_id), request TEXT NOT NULL,
    container_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES inventory_items(id),
    command TEXT NOT NULL, checkpoint TEXT, result TEXT,
    CHECK ((checkpoint IS NULL) = (result IS NULL)), PRIMARY KEY(character_id,request)
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS stash_claims_pending_box ON stash_claims(container_id) WHERE result IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS stash_claims_pending_item ON stash_claims(item_id) WHERE result IS NULL;
  CREATE INDEX IF NOT EXISTS stash_claims_box_history ON stash_claims(container_id);`);
  const byRequest=db.prepare('SELECT * FROM stash_claims WHERE character_id=? AND request=?');
  const pending=db.prepare('SELECT 1 FROM stash_claims WHERE container_id=? AND result IS NULL');
  const history=db.prepare('SELECT MAX(rowid) AS head FROM stash_claims WHERE container_id=?');
  const reserve=db.prepare('INSERT INTO stash_claims VALUES (?,?,?,?,?,NULL,NULL)');
  const commit=db.prepare('UPDATE stash_claims SET checkpoint=?,result=? WHERE character_id=? AND request=? AND result IS NULL');
  const oldDelivery=db.prepare('SELECT 1 FROM loot_receipts WHERE id=? AND acknowledged=0');
  const projection=db.prepare('SELECT 1 FROM projected_items WHERE item_id=?');
  const consumed=db.prepare('SELECT 1 FROM inventory_consumption WHERE item_id=?');
  const active=new Map();
  const dispatching=new Set();
  const reading=new Set();
  const permit={};
  const containers=openContainers(db,{authorize({actor,endpoint,action,itemId,context}) {
    const command=context?.command;
    if (context?.permit!==permit || actor!==command?.characterId) return false;
    if (action==='list' || action==='remove') return endpoint.worldId===worldId && endpoint.level===command.level &&
      endpoint.containerId===command.containerId && (action==='list' || itemId===command.itemId);
    return action==='add' && endpoint.characterId===actor && itemId===command.itemId;
  }});

  function session(handle) {
    const live=liveSession(handle);
    if (live?.active!==true || !matches(uuid,live.characterId) || !matches(map,live.pose?.level) ||
      !validPosition(live.pose)) fail('STASH_UNAUTHENTICATED');
    return live;
  }

  function gate(handle,characterId,target) {
    const live=session(handle);
    if (live.characterId!==characterId || live.pose.level!==target.level) fail('STASH_UNAUTHENTICATED');
    if (Math.hypot(live.pose.x-target.x,live.pose.y-target.y,live.pose.z-target.z)>3 ||
      reachable(live,target,'take')!==true) fail('STASH_OUT_OF_REACH');
    return live;
  }

  function runtime(level) {
    const channel=nativeFor(level);
    if (!matches(uuid,channel?.epoch) || !['retire','observe','snapshot'].every(key=>typeof channel[key]==='function'))
      fail('STASH_WORKER_UNAVAILABLE');
    return channel;
  }

  function ref(command) { return {worldId,level:command.level,containerId:command.containerId}; }
  function checkStock(command) {
    const context={permit,command};
    const ledger=containers.list(command.characterId,ref(command),context);
    if (ledger.container.revision!==command.containerRevision) fail('CONTAINER_CHANGED');
    const lot=ledger.items.find(item=>item.id===command.itemId);
    if (!lot || lot.revision!==command.itemRevision || !same(metadata,lot,command)) fail('ITEM_CHANGED');
    if (consumed.get(lot.id) || oldDelivery.get(lot.id) || projection.get(lot.id) ||
        (delivery && !isDeliverableStashLot(lot)) || deliverable(lot,command.characterId)!==true)
      fail('STASH_ITEM_UNAVAILABLE');
    return context;
  }

  function verifyRequest(row,input) {
    const command=JSON.parse(row.command);
    if (!same(keys,command,input)) fail('STASH_CLAIM_CONFLICT');
    return command;
  }

  function authorization(command) {
    if (!matches(uuid,command?.characterId) || !matches(uuid,command.request)) return false;
    const row=byRequest.get(command.characterId,command.request);
    if (!row || row.result!==null) return false;
    const persisted=JSON.parse(row.command);
    if (!dispatching.has(persisted.operation) || !same(Object.keys(persisted),persisted,command) ||
      nativeFor(persisted.level)?.epoch!==persisted.epoch) return false;
    try { checkStock(persisted); return true; }
    catch { return false; }
  }

  async function settle(row, initial=false) {
    if (row.result) return {...JSON.parse(row.result),replayed:true};
    const command=Object.freeze(JSON.parse(row.command));
    const key=command.operation;
    if (active.has(key)) return active.get(key);
    const task=Promise.resolve().then(async ()=>{
      const channel=runtime(command.level);
      if (channel.epoch!==command.epoch) fail('STASH_WORKER_CHANGED');
      function current() {
        if (nativeFor(command.level)!==channel || channel.epoch!==command.epoch) fail('STASH_WORKER_CHANGED');
      }
      function proof(report) {
        return report?.status==='retired' && same(Object.keys(command),command,report);
      }
      // After the durable reservation only the original dispatch can issue
      // a removal. All later attempts must observe its exact operation.
      if (initial) {
        dispatching.add(key);
        try {
          if (!authorization(command) || await channel.retire(command)!=='pending') fail('STASH_RETIREMENT_UNVERIFIED');
        } finally { dispatching.delete(key); }
      }
      const deadline=performance.now()+timeout;
      let observed=false;
      do {
        current();
        observed=proof(await channel.observe(command));
        if (!observed && performance.now()<deadline) await delay(30);
      } while (!observed && performance.now()<deadline);
      if (!observed) fail('STASH_RETIREMENT_UNVERIFIED');
      current();
      const first=await channel.snapshot(command);
      current();
      const saved=await channel.snapshot(command);
      current();
      if (!matches(stem,first?.stem) || !matches(stem,saved?.stem) || first.stem===saved.stem ||
          !proof(await channel.observe(command))) fail('STASH_CHECKPOINT_REQUIRED');
      current();
      return write(db,()=>{
        const stored=byRequest.get(command.characterId,command.request);
        if (stored.result) return {...JSON.parse(stored.result),replayed:true};
        const context=checkStock(command);
        const moved=containers.transfer(command.characterId,'stash_claim_'+command.request,[{
          itemId:command.itemId,revision:command.itemRevision,
          from:{...ref(command),revision:command.containerRevision},to:{characterId:command.characterId},
        }],context);
        const item=moved.items[0];
        const result={container:moved.containers[0],item:{id:item.id,revision:item.revision,...pick(metadata,item)}};
        delivery?.enqueue(command.characterId,item);
        if (commit.run(saved.stem,JSON.stringify(result),command.characterId,command.request).changes!==1)
          fail('STASH_CLAIM_CONFLICT');
        return {...result,replayed:false};
      });
    }).finally(()=>active.delete(key));
    active.set(key,task);
    return task;
  }

  async function claim(handle,input) {
    input=request(input);
    const caller=session(handle);
    const characterId=caller.characterId;
    const old=byRequest.get(characterId,input.request);
    if (old) {
      const command=verifyRequest(old,input);
      if (caller.pose.level!==command.level) fail('STASH_UNAUTHENTICATED');
      return settle(old);
    }
    if (reading.has(input.containerId) || pending.get(input.containerId)) fail('STASH_CLAIM_BUSY');
    const level=caller.pose.level;
    const channel=runtime(level);
    // Keep a second withdrawal from reading the worker while the first one
    // moves from its asynchronous inventory read to a durable reservation.
    // Validation and the SQLite reservation below are synchronous.
    let snapshot;
    reading.add(input.containerId);
    try { snapshot=await readApproved(handle,input.containerId); }
    finally { reading.delete(input.containerId); }
    const {container,position}=snapshot ?? {};
    if (snapshot?.container?.worldId!==worldId || container.level!==level || container.containerId!==input.containerId ||
      !Array.isArray(snapshot.items) || !integer(snapshot.nativeId,65534) || position?.level!==level ||
      !validPosition(position)) fail('STASH_ITEM_UNAVAILABLE');
    gate(handle,characterId,position);
    if (container.revision!==input.containerRevision) fail('CONTAINER_CHANGED');
    const item=snapshot.items.find(item=>item.id===input.itemId);
    if (!item || item.revision!==input.itemRevision || !matches(section,item.section) || item.count!==1 || item.ammo!==0 ||
        !Number.isFinite(item.condition) || item.condition<0 || item.condition>1 || !integer(item.nativeId,65534) ||
        item.nativeId===snapshot.nativeId) fail('STASH_ITEM_UNAVAILABLE');
    if (nativeFor(level)!==channel) fail('STASH_WORKER_CHANGED');
    const command={...input,...pick(metadata,item),...pick(['x','y','z'],position),worldId,level,characterId,epoch:channel.epoch,
      boxNativeId:snapshot.nativeId,itemNativeId:item.nativeId,operation:randomUUID()};
    const {row,initial}=write(db,()=>{
      gate(handle,characterId,position);
      const previous=byRequest.get(characterId,input.request);
      if (previous) { verifyRequest(previous,input); return {row:previous}; }
      if (pending.get(input.containerId)) fail('STASH_CLAIM_BUSY');
      checkStock(command);
      reserve.run(characterId,input.request,input.containerId,input.itemId,JSON.stringify(command));
      return {row:byRequest.get(characterId,input.request),initial:true};
    });
    return settle(row,initial);
  }

  return {
    claim,authorization,
    blocked: id=>matches(uuid,id) && !!pending.get(id),
    version: id=>matches(uuid,id) ? history.get(id).head : null,
    // Private recovery does not depend on the claimant preserving a socket.
    async recover(characterId,id) {
      if (!matches(uuid,characterId) || !matches(uuid,id)) fail('INVALID_STASH_CLAIM');
      const row=byRequest.get(characterId,id);
      if (!row) fail('STASH_CLAIM_UNKNOWN');
      return settle(row);
    },
  };
}
