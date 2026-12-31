import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openContainers } from '../src/containers.mjs';
import { stashDiscoveryLimit } from '../src/stash-scene.mjs';
import { validPosition } from '../src/world.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{32}$/;
const map = /^[a-z0-9_]{1,64}$/;
const requestId = /^[A-Za-z0-9_-]{1,64}$/;
const section = /^[A-Za-z0-9_.-]{1,96}$/;
const commandFile = 'stash-host-request.txt';
const outputFile = 'stash-host-output.txt';
const flagFile = 'stash-host-test.flag';
const checkpointName = /^[a-z0-9_-]{1,96}$/;
const workerError = new Set(['missing', 'unresolved', 'invalid_anchor', 'wrong_world', 'wrong_level', 'unmanaged_contents', 'capacity']);
const maxReach = 3;

const matching = (pattern, value) => typeof value === 'string' && pattern.test(value);
const integer = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const distance = (a, b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

function fail(code) {
  throw Object.assign(Error(code), { code });
}

function position(value) {
  return value && matching(map,value.level) && validPosition(value);
}

function removeOwned(path, bytes) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() && readFileSync(path).equals(Buffer.from(bytes))) unlinkSync(path);
}

export function stageStashHost(root, { disposable } = {}) {
  const target = resolve(root);
  if (disposable !== true || !lstatSync(target, { throwIfNoEntry: false })?.isDirectory()
      || !lstatSync(join(target,'.zonem-host'), { throwIfNoEntry: false })?.isFile())
    throw Error('Stash host overlay requires a disposable provisioned worker');
  const gamedata = join(target,'gamedata');
  const scripts = join(gamedata,'scripts');
  for (const directory of [gamedata,scripts]) {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) mkdirSync(directory);
    else if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unexpected worker scripts directory');
  }
  const script = join(scripts,'zonem_stash_host.script');
  const body = readFileSync(new URL('./stash-host.script',import.meta.url));
  writeFileSync(script,body,{ flag:'wx' });
  return () => removeOwned(script,body);
}

function numeric(value) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) fail('INVALID_STASH_WORKER_REPORT');
  return Number(value);
}

function decodePosition(fields, level) {
  const [x,y,z,levelVertex,gameVertex] = fields.map(numeric);
  const p = {level,x,y,z,levelVertex,gameVertex};
  if (!position(p) || !integer(levelVertex,4_294_967_294) || !integer(gameVertex,65_534))
    fail('INVALID_STASH_WORKER_REPORT');
  return p;
}

export function parseStashHostReport(raw, expected) {
  if (!raw.endsWith('\nEND\n')) return;
  const lines = raw.slice(0,-5).split('\n');
  const header = lines.shift().split(' ');
  const [version,epoch,nonce,status,worldId,level,containerId] = header;
  if (epoch !== expected.epoch || nonce !== expected.nonce) return;
  if (raw.length > 16_384 || header.length !== 7 || version !== 'STASHHOST1'
      || worldId !== expected.worldId || level !== expected.level || containerId !== expected.containerId)
    fail('INVALID_STASH_WORKER_REPORT');
  if (workerError.has(status) && !lines.length) return {status};
  const fields = lines.shift()?.split(' ') ?? [];
  if (status === 'anchor' && fields.length === 6 && fields[0] === 'ANCHOR' && !lines.length)
    return {status, position:decodePosition(fields.slice(1),level)};
  if (status !== 'ready' || fields.length !== 7 || fields[0] !== 'BOX' || lines.length > 64)
    fail('INVALID_STASH_WORKER_REPORT');
  const nativeId = numeric(fields[1]);
  if (!integer(nativeId,65_534)) fail('INVALID_STASH_WORKER_REPORT');
  const nativeIds = new Set([nativeId]), lotIds = new Set();
  const items = lines.map((line) => {
    const fields = line.split(' ');
    const [kind,id,native,itemSection,cond] = fields;
    const nativeId = numeric(native);
    const condition = numeric(cond);
    if (fields.length !== 5 || kind !== 'ITEM' || !matching(uuid,id) || !matching(section,itemSection)
        || !integer(nativeId,65_534) || nativeIds.has(nativeId) || lotIds.has(id)
        || !Number.isFinite(condition) || condition < 0 || condition > 1) fail('INVALID_STASH_WORKER_REPORT');
    nativeIds.add(nativeId);
    lotIds.add(id);
    return {id,nativeId,section:itemSection,condition};
  });
  return {status,nativeId,position:decodePosition(fields.slice(2),level),items};
}

export function openStashWorker(host, { level, timeout = 12_000 } = {}) {
  if (!matching(map,level) || typeof host?.snapshot !== 'function' || !host.dir
      || !integer(timeout,120_000) || timeout < 1) throw Error('Stash worker needs persistence and a valid level');
  const epoch = randomUUID().replaceAll('-','');
  const flag = join(host.dir,flagFile);
  const request = join(host.dir,commandFile);
  const output = join(host.dir,outputFile);
  if (lstatSync(request, { throwIfNoEntry:false })) fail('STALE_STASH_WORKER_REQUEST');
  const enabled = epoch + '\n';
  writeFileSync(flag,enabled,{flag:'wx'});
  let queued = 0, closed = false;
  let tail = Promise.resolve();

  async function dispatch(op, refs) {
    if (closed) fail('STASH_WORKER_CLOSED');
    if (readFileSync(flag,'utf8') !== enabled) fail('STASH_WORKER_FLAG_CHANGED');
    const nonce = randomUUID().replaceAll('-','');
    const {worldId,containerId,position:p} = refs;
    const expected = {epoch,nonce,worldId,level,containerId};
    const body = ['STASHHOST1',epoch,nonce,op,worldId,level,containerId,p.x,p.y,p.z].join(' ') + '\nEND\n';
    writeFileSync(request,body,{flag:'wx'});
    try {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (host.child && (host.child.exitCode != null || host.child.signalCode != null)) fail('STASH_WORKER_EXITED');
        try {
          const reply = parseStashHostReport(readFileSync(output,'utf8'),expected);
          if (reply) return reply;
        } catch (error) {
          if (!['ENOENT','EBUSY','EACCES','EPERM'].includes(error.code)) throw error;
        }
        await sleep(60);
      }
      fail('STASH_WORKER_TIMEOUT');
    } finally {
      removeOwned(request,body);
    }
  }

  function send(op, refs) {
    if (!['probe','create','inspect'].includes(op) || !matching(hex,refs?.worldId)
        || !matching(uuid,refs.containerId) || !position(refs.position) || refs.position.level !== level)
      return Promise.reject(Error('Invalid stash worker command'));
    if (queued >= 8 || closed) return Promise.reject(Error('Stash worker channel unavailable'));
    queued++;
    const copy = {...refs, position:{...refs.position}};
    const pending = tail.then(() => dispatch(op,copy)).finally(() => { queued--; });
    tail = pending.catch(() => {});
    return pending;
  }

  return {
    send,
    snapshot: () => host.snapshot(),
    async close() {
      closed = true;
      await tail;
      removeOwned(flag,enabled);
    },
  };
}

function transaction(db, fn) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT stash_world_write' : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? 'RELEASE stash_world_write' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO stash_world_write; RELEASE stash_world_write' : 'ROLLBACK');
    throw error;
  }
}

// Only the trusted live server constructs these dependencies. No peer sends a worker command.
export function openStashWorld(db, {
  enabled, worldId, liveSession, placement, reachable, canSpend, workerFor,
} = {}) {
  if (enabled !== true || !matching(hex,worldId) ||
      [liveSession,placement,reachable,canSpend,workerFor].some((fn) => typeof fn !== 'function'))
    throw Error('Native stash test channel requires server policies and explicit enablement');
  if (db.prepare("SELECT value FROM world_meta WHERE key = 'world_id'").get()?.value !== worldId)
    throw Error('Native stash registry must use the current world database');
  db.exec(`
    CREATE TABLE IF NOT EXISTS test_native_stashes (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL REFERENCES characters(character_id),
      request TEXT NOT NULL,
      backpack TEXT NOT NULL UNIQUE REFERENCES inventory_items(id),
      backpack_revision INTEGER NOT NULL,
      level TEXT NOT NULL,
      x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
      checkpoint TEXT,
      UNIQUE (character_id, request)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS test_native_stashes_nearby ON test_native_stashes(level,x)
      WHERE checkpoint IS NOT NULL;
  `);
  const byRequest = db.prepare('SELECT * FROM test_native_stashes WHERE character_id=? AND request=?');
  const byId = db.prepare('SELECT * FROM test_native_stashes WHERE id=?');
  const create = db.prepare('INSERT INTO test_native_stashes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)');
  const activate = db.prepare('UPDATE test_native_stashes SET checkpoint=? WHERE id=? AND checkpoint IS NULL');
  const spend = db.prepare('INSERT INTO inventory_consumption (item_id, units) VALUES (?, 1)');
  const stock = db.prepare(`SELECT owner,section,count,ammo,revision,
    EXISTS(SELECT 1 FROM inventory_consumption WHERE item_id=inventory_items.id) AS spent
    FROM inventory_items WHERE id=?`);
  const active = new Map();
  const permit = {};
  const containers = openContainers(db, {
    authorize({actor,endpoint,action,context}) {
      return action === 'list' && context?.permit === permit && context.actor === actor
        && endpoint.level === context.level && endpoint.containerId === context.containerId;
    },
  });
  const near = db.prepare(`SELECT s.id,s.level,s.x,s.y,s.z,c.revision,
      (s.x - $x) * (s.x - $x) + (s.y - $y) * (s.y - $y) + (s.z - $z) * (s.z - $z) AS d2
    FROM test_native_stashes s JOIN inventory_containers c
      ON c.world_id=$worldId AND c.level=s.level AND c.container_id=s.id
    WHERE s.checkpoint IS NOT NULL AND s.level=$level
      AND s.x BETWEEN $x-$reach AND $x+$reach
      AND s.y BETWEEN $y-$reach AND $y+$reach
      AND s.z BETWEEN $z-$reach AND $z+$reach AND d2 <= $reach*$reach
    ORDER BY d2,s.id LIMIT $limit`);

  function session(handle) {
    const live = liveSession(handle);
    if (live?.active !== true || !matching(uuid,live.characterId) || !position(live.pose))
      fail('STASH_UNAUTHENTICATED');
    return live;
  }

  function access(live, target, action) {
    if (!position(target) || live.pose.level !== target.level || distance(live.pose,target) > maxReach
        || reachable(live,target,action) !== true) fail('STASH_OUT_OF_REACH');
  }

  const ref = (row) => ({worldId,level:row.level,containerId:row.id});
  const anchorOf = ({level,x,y,z}) => ({level,x,y,z});
  const command = (row) => ({...ref(row),position:anchorOf(row)});
  const validWorker = (level) => {
    const worker = workerFor(level);
    if (!worker || typeof worker.send !== 'function' || typeof worker.snapshot !== 'function')
      fail('STASH_WORKER_UNAVAILABLE');
    return worker;
  };

  function validateBox(native, row) {
    if (native.status !== 'ready') fail('STASH_NATIVE_' + native.status.toUpperCase());
    if (!integer(native.nativeId,65_534) || !position(native.position) || native.position.level !== row.level
        || distance(native.position,row) > 0.5 || !Array.isArray(native.items)) fail('STASH_NATIVE_MISMATCH');
    return native;
  }

  function approvedInventory(native, ledger) {
    if (native.items.length !== ledger.items.length) fail('STASH_CONTENTS_UNVERIFIED');
    const approved = new Map(ledger.items.map((item) => [item.id,item]));
    const handles = new Map();
    for (const item of native.items) {
      const row = approved.get(item.id);
      if (!row || handles.has(item.id) || item.section !== row.section || row.count !== 1 || row.ammo !== 0
          || !Number.isFinite(item.condition) || Math.abs(item.condition-row.condition) > 0.0001)
        fail('STASH_CONTENTS_UNVERIFIED');
      handles.set(item.id,item.nativeId);
    }
    return ledger.items.map((item) => ({...item,nativeId:handles.get(item.id)}));
  }

  async function materialize(row) {
    if (row.checkpoint) return;
    let pending = active.get(row.id);
    if (!pending) {
      pending = (async () => {
        const worker = validWorker(row.level);
        const native = validateBox(await worker.send('create',command(row)),row);
        if (native.items.length !== 0) fail('STASH_CONTENTS_UNVERIFIED');
        // The worker may coalesce the first call with an older live snapshot.
        const first = await worker.snapshot();
        const {stem} = await worker.snapshot();
        if (!matching(checkpointName,stem) || stem === first?.stem) fail('STASH_CHECKPOINT_REQUIRED');
        const current = validateBox(await worker.send('inspect',command(row)),row);
        if (workerFor(row.level) !== worker) fail('STASH_WORKER_CHANGED');
        if (current.nativeId !== native.nativeId || current.items.length !== 0)
          fail('STASH_NATIVE_MISMATCH');
        transaction(db,() => {
          containers.register(ref(row));
          activate.run(stem,row.id);
        });
      })().finally(() => active.delete(row.id));
      active.set(row.id,pending);
    }
    await pending;
  }

  function validateRequest(input) {
    if (!input || Object.keys(input).length !== 3 || !matching(requestId,input.request)
        || !matching(uuid,input.backpackId) || !integer(input.revision,Number.MAX_SAFE_INTEGER))
      fail('INVALID_STASH_REQUEST');
  }

  function checkBackpack(live, input) {
    const item = stock.get(input.backpackId);
    if (!item || item.owner !== live.characterId || item.section !== 'itm_backpack' || item.count !== 1
        || item.ammo !== 0 || item.revision !== input.revision || item.spent
        || canSpend(live,input.backpackId) !== true) fail('STASH_BACKPACK_UNAVAILABLE');
  }

  function matchRequest(row, input) {
    if (row.backpack !== input.backpackId || row.backpack_revision !== input.revision)
      fail('STASH_REQUEST_CONFLICT');
    return row;
  }

  async function read(handle, id) {
    if (!matching(uuid,id)) fail('INVALID_STASH_ID');
    const before = session(handle);
    const row = byId.get(id);
    if (!row?.checkpoint) fail('STASH_NOT_READY');
    access(before,row,'list');
    const worker = validWorker(row.level);
    const native = validateBox(await worker.send('inspect',command(row)),row);
    if (workerFor(row.level) !== worker) fail('STASH_WORKER_CHANGED');
    const live = session(handle);
    if (live.characterId !== before.characterId) fail('STASH_UNAUTHENTICATED');
    access(live,native.position,'list');
    const ledger = containers.list(live.characterId,ref(row),{permit,actor:live.characterId,...ref(row)});
    return {container:ledger.container, nativeId:native.nativeId, position:native.position,
      checkpoint:row.checkpoint, items:approvedInventory(native,ledger)};
  }

  function nearby(handle) {
    const live = session(handle);
    const {level,x,y,z} = live.pose;
    // Discovery only identifies previously checkpointed anchors. Opening a
    // discovered stash separately verifies the current worker and contents.
    const rows = near.all({$worldId:worldId,$level:level,$x:x,$y:y,$z:z,$reach:maxReach,$limit:stashDiscoveryLimit*3});
    const found = [];
    for (const row of rows) {
      const position = anchorOf(row);
      if (reachable(live,position,'list') !== true) continue;
      found.push({container:{...ref(row),revision:row.revision},position});
      if (found.length === stashDiscoveryLimit) break;
    }
    return found;
  }

  async function place(handle,input) {
    validateRequest(input);
    // Snapshot the request and the authenticated character before asynchronous checks.
    input = {...input};
    const caller = session(handle);
    let row = byRequest.get(caller.characterId,input.request);
    if (!row) {
      checkBackpack(caller,input);
      const requested = placement(caller);
      access(caller,requested,'place');
      const target = anchorOf(requested);
      const worker = validWorker(target.level);
      const id = randomUUID();
      const probe = await worker.send('probe',{worldId,containerId:id,position:target});
      if (probe.status !== 'anchor' || !position(probe.position) || probe.position.level !== target.level
          || distance(target,probe.position) > 0.85) fail('STASH_INVALID_ANCHOR');
      const live = session(handle);
      if (live.characterId !== caller.characterId) fail('STASH_UNAUTHENTICATED');
      if (workerFor(target.level) !== worker) fail('STASH_WORKER_CHANGED');
      access(live,probe.position,'place');
      row = transaction(db,() => {
        const previous = byRequest.get(live.characterId,input.request);
        if (previous) return matchRequest(previous,input);
        checkBackpack(live,input);
        // The existing depletion API allocates by section. This consumes the
        // exact, verified one-unit lot in the same transaction as the journal.
        spend.run(input.backpackId);
        const {level,x,y,z} = probe.position;
        create.run(id,live.characterId,input.request,input.backpackId,input.revision,level,x,y,z);
        return byId.get(id);
      });
    }
    matchRequest(row,input);
    const live = session(handle);
    if (live.characterId !== caller.characterId) fail('STASH_UNAUTHENTICATED');
    access(live,row,'place');
    await materialize(row);
    if (session(handle).characterId !== caller.characterId) fail('STASH_UNAUTHENTICATED');
    return read(handle,row.id);
  }

  // The trusted server can retry committed, unresolved placements after a restart.
  async function recover(id) {
    if (!matching(uuid,id)) fail('INVALID_STASH_ID');
    const row = byId.get(id);
    if (!row) fail('STASH_UNKNOWN');
    await materialize(row);
  }

  return {place,read,nearby,recover};
}

// An optional private route. The caller supplies the handle from the already
// authenticated socket and never obtains it from a request field.
export function stashTestCommand(stashes, handle, message) {
  if (message?.type === 'stash-test-place' && Object.keys(message).length === 4) {
    const {request,backpackId,revision} = message;
    return stashes.place(handle,{request,backpackId,revision});
  }
  if (message?.type === 'stash-test-list' && Object.keys(message).length === 2)
    return stashes.read(handle,message.containerId);
  return Promise.reject(Object.assign(Error('INVALID_STASH_TEST_COMMAND'),{code:'INVALID_STASH_TEST_COMMAND'}));
}
