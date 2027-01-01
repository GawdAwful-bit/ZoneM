import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { validPosition } from '../src/world.mjs';
import { openStashWorld } from './stash-world.mjs';

const script = new URL('./stash-use-live.script',import.meta.url);
const prefix = 'ZM_STASH_USE_PROBE_1';
const flagName = 'stash-use-probe.flag';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const world = /^[a-f0-9]{32}$/;
const map = /^[a-z0-9_]{1,64}$/;
const valid = (re,value) => typeof value === 'string' && re.test(value);
const stat = path => lstatSync(path,{throwIfNoEntry:false});

function directory(path) {
  const root = resolve(path);
  assert(stat(root)?.isDirectory() && realpathSync(root) === root,'Expected a physical disposable directory');
  return root;
}

function read(path, limit) {
  try {
    const info = stat(path);
    if (!info) return;
    assert(info.isFile() && info.size <= limit,'Unexpected stash probe mailbox entry');
    return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

function unlinkOwned(path, bytes) {
  const info = stat(path);
  if (info?.isFile() && info.size === bytes.length && readFileSync(path).equals(bytes)) unlinkSync(path);
}

export function stagePrivateStashScene(root, { disposable, take = false } = {}) {
  assert(disposable === true,'Stash scene staging requires a private server copy');
  assert(typeof take === 'boolean','Choose stash Take staging explicitly');
  const dir=directory(join(directory(root),'src'));
  const files=(take ? ['stash-scene.mjs','stash-claim.mjs','stash-claim-scene.mjs'] : ['stash-scene.mjs'])
    .map(name=>[join(dir,name),readFileSync(new URL('../src/'+name,import.meta.url))]);
  const owned=[];
  try {
    for (const [path,bytes] of files) {
      writeFileSync(path,bytes,{flag:'wx'});
      owned.push([path,bytes]);
    }
  } catch (error) {
    for (const [path,bytes] of owned) unlinkOwned(path,bytes);
    throw error;
  }
}

export function privateStashUsePolicy(playerIds, current, {take=false}={}) {
  assert(Array.isArray(playerIds) && playerIds.length === 2 && new Set(playerIds).size === 2 &&
    playerIds.every(id => typeof id === 'string' && /^[\w-]{1,40}$/.test(id)) && typeof current === 'function' &&
    typeof take==='boolean','Stash probe requires two explicit private accounts');
  let authorize;
  return {
    enabled:true,
    playerIds:[...playerIds],
    placement:()=>undefined,
    canSpend:()=>false,
    reachable:(session,target,action)=>(action==='list' || (take && action==='take')) && current()?.reachable(session,target)===true,
    workerFor:level=>current()?.workerFor(level),
    ...(take && {
      withdrawals:{
        enabled:true,
        nativeFor:level=>current()?.nativeFor?.(level),
        bindAuthorization(fn) {
          assert(typeof fn==='function','Expected the authoritative stash claim permit');
          authorize=fn;
        },
      },
      authorizeTake:command=>authorize?.(command)===true,
    }),
    openAuthority(db,policy) {
      const {read,nearby}=openStashWorld(db,policy);
      async function place() {
        throw Object.assign(Error('Read-only stash playtest'),{code:'STASH_BACKPACK_UNAVAILABLE'});
      }
      return {read,nearby,place};
    },
  };
}

export function clearedStashUseMailbox(mailbox, {generation:previous,worldId,characterId,level}) {
  const scene = read(join(mailbox,'scene.txt'),65536);
  const native = read(join(mailbox,'native.txt'),4096);
  if (!scene?.endsWith('\nEND\n') || !native?.endsWith('\nEND\n')) return false;
  const generation = /^(\S+) \d+ 0 \d+ \d+\n/.exec(scene)?.[1];
  const state = `\nstashv-state ${generation} ${worldId} ${characterId} ${level} `;
  return valid(uuid,generation) && generation!==previous && native.startsWith(generation+' ') &&
    scene.includes(`\nstash-session ${generation} ${worldId} ${characterId} ${level}\n`) && scene.includes(state) &&
    !/\nstashv-(box|open|item|denied) /.test(scene) && !native.includes('\nstashv-use ');
}

// Opt-in caller stages only the observer in its own disposable game. The
// launcher itself installs and removes the normal interaction modules.
export function stageDisposableStashUseProbe(game, { disposable } = {}) {
  assert(disposable === true,'Stash Use probe requires an explicitly disposable game');
  const root = directory(game);
  const scripts = directory(join(directory(join(root,'gamedata')),'scripts'));
  const path = join(scripts,'zonem_stash_use_probe.script');
  const bytes = readFileSync(script);
  writeFileSync(path,bytes,{flag:'wx'});
  return () => { directory(scripts); unlinkOwned(path,bytes); };
}

export function parseStashUseReceipt(text, scope) {
  if (typeof text !== 'string' || !text.endsWith('\nEND\n')) return;
  const lines = text.split('\n');
  assert(lines.length === 4 && lines[0] === `${prefix} ${scope.run} ${scope.generation} ${scope.stashId}`,
    'Unexpected stash Use receipt scope');
  if (lines[1].startsWith('FAIL ')) throw Error('Native stash probe: '+lines[1].slice(5));
  const match = /^PASS ([1-9]\d{0,9}) (\d{1,16}) (\d{1,2}) (\d{1,3}) (1)$/.exec(lines[1]);
  assert(match,'Malformed stash Use receipt');
  const [sequence,revision,rows,inventory,presses] = match.slice(1).map(Number);
  assert(Number.isSafeInteger(revision) && rows<=64 && inventory<=512,'Invalid stash Use receipt counts');
  return {sequence,revision,rows,inventory,presses};
}

// Feed this from play(...).onEvent. `native` records the request the bridge
// actually sent, and `stash-result` carries the correlated accepted snapshot.
export function observeStashUse() {
  const events = [];
  return {
    onEvent(event) {
      if ((event?.type === 'native' && event.stash?.action === 'view') ||
        (event?.type === 'stash-result' && event.action === 'view')) {
        events.push(structuredClone(event.type==='native' ? {type:event.type,stash:event.stash} : event));
        if (events.length>64) events.shift();
      }
    },
    drain() { return events.splice(0); },
  };
}

function ready(peer, scope) {
  const mailbox = peer.mailbox;
  assert(read(join(mailbox,'test.flag'),1024) !== undefined && read(join(mailbox,'replica.txt'),16)==='client' &&
    read(join(mailbox,'stash-view.flag'),32)==='ZM_STASH_USE_1\n' && read(join(mailbox,'link.txt'),32)==='online',
  'Expected an online disposable launcher in private stash mode');
  const scene = read(join(mailbox,'scene.txt'),65536);
  if (!scene?.endsWith('\nEND\n')) return false;
  const generation = /^(\S+) \d+ 0 \d+ \d+\n/.exec(scene)?.[1];
  assert(generation===scope.generation && scene.includes(`\nstash-session ${scope.generation} ${scope.worldId} ${scope.characterId} ${scope.level}\n`),
    'Paired stash admission changed');
  return scene.includes(`\nstashv-box ${scope.stashId} `);
}

export async function runPairedStashUse({ peers, expected, disposable, signal, timeout=15_000, take }={}) {
  const { container,position,items } = expected ?? {};
  assert(disposable===true && Array.isArray(peers) && peers.length===2 && valid(uuid,container?.containerId) &&
    valid(world,container.worldId) && valid(map,container.level) && Number.isSafeInteger(container.revision) &&
    container.revision>=0 && position?.level===container.level && validPosition(position) && Array.isArray(items) &&
    items.length<=64 && Number.isInteger(timeout) && timeout>=1000 && timeout<=120_000,'Invalid paired stash Use setup');
  if (take !== undefined) assert(typeof take==='function' && items.length===1 && items[0].section==='bandage',
    'The private Take probe requires one verified bandage');
  const stashId = container.containerId;
  const active = signal ? AbortSignal.any([signal,AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  const clients = peers.map(peer => {
    const {generation,worldId,characterId,level} = peer.admission ?? {};
    assert(valid(uuid,generation) && valid(uuid,characterId) && worldId===container.worldId && level===container.level &&
      typeof peer.observed?.drain==='function','Expected an authenticated stash visit');
    const mailbox = directory(peer.mailbox);
    const run = randomUUID().replaceAll('-','');
    return {...peer,mailbox,scope:{run,generation,worldId,characterId,level,stashId},
      flag:join(mailbox,flagName),report:join(mailbox,`stash-use-probe-${run}.result`),requests:new Set()};
  });
  assert(clients[0].mailbox!==clients[1].mailbox && clients[0].scope.characterId!==clients[1].scope.characterId,
    'Expected two distinct stash clients');

  async function until(check) {
    while (!active.aborted) {
      const value=check();
      if (value) return value;
      await delay(40,undefined,{signal:active});
    }
    active.throwIfAborted();
  }

  try {
    await until(() => clients.every(({scope,...peer}) => ready(peer,scope)));
    for (const client of clients) {
      active.throwIfAborted();
      client.observed.drain();
      const {run,generation,worldId,characterId,level} = client.scope;
      const bytes=Buffer.from(`${prefix} ${run} ${generation} ${worldId} ${characterId} ${level} ${stashId}${take?' TAKE':''}\n`);
      writeFileSync(client.flag,bytes,{flag:'wx'});
      client.bytes=bytes;
    }
    const opened = await until(() => {
      for (const client of clients) {
        ready(client,client.scope);
        for (const event of client.observed.drain()) {
          if (event.type==='native' && event.stash.containerId===stashId) {
            assert(valid(uuid,event.stash.request),'Malformed launcher stash request');
            client.requests.add(event.stash.request);
            assert(client.requests.size===1,'One native Use sent multiple stash requests');
          }
          if (event.type==='stash-result' && client.requests.has(event.request) && event.generation===client.scope.generation) {
            assert(event.ok===true,'Server rejected the native stash open');
            assert.deepEqual(event.container,container);
            // stash-scene exposes coordinates only. Native graph vertex IDs
            // are private worker state and must never appear in this reply.
            const {level,x,y,z}=position;
            assert.deepEqual(event.position,{level,x,y,z});
            assert.deepEqual(event.items,items);
            client.result=event;
          }
        }
        client.receipt ??= parseStashUseReceipt(read(client.report,512),client.scope);
        if (client.receipt) assert(client.receipt.revision===container.revision && client.receipt.rows===items.length,
          'Native panel differs from the authoritative snapshot');
      }
      if (clients.every(client => client.result && client.receipt))
        return {stashId,peers:clients.map(({scope,report,result,receipt}) => ({scope,report,request:result.request,...receipt}))};
    });
    if (take) opened.take=await take({opened,expected,signal:active});
    return opened;
  } finally {
    for (const client of clients) if (client.bytes) unlinkOwned(client.flag,client.bytes);
  }
}
