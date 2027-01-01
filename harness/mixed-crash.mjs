import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename,dirname,join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connect } from '../client/session.mjs';
import { createCertificate } from '../dedicated/certificate.mjs';
import { run as runDedicated } from '../dedicated/server.mjs';
import { cordonSpawn,PLAYTEST } from '../src/world.mjs';

const host = '127.0.0.1';
const executable = fileURLToPath(import.meta.url);
const workspace = dirname(dirname(executable));
const scratch = join(workspace,'.local','temp98');
const marker = '.mixed-crash-owner';
const worldPattern = /^[a-f0-9]{32}$/;
const characterPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const usage = 'Usage: node harness/mixed-crash.mjs --live [--transport tls|tcp] [--players 2..32]';

function pose(row) {
  return { level: row.level,x: row.x,y: row.y,z: row.z,yaw: row.yaw };
}

function samePose(row,expected) {
  return row?.level === expected.level && ['x','y','z','yaw'].every((key) => row[key] === expected[key]);
}

function physical(path) {
  return lstatSync(path,{ throwIfNoEntry: false })?.isDirectory();
}

const worldPath = (root) => join(root,'data','world.sqlite');

function checkpoint(db) {
  return {
    worldId: db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value,
    characters: db.prepare('SELECT player,character_id AS characterId,level,x,y,z,yaw FROM characters ORDER BY player')
      .all().map(({ player,characterId,...point }) => ({ id: player,characterId,pose: point })),
  };
}

function readCheckpoint(root) {
  const db = new DatabaseSync(worldPath(root),{ readOnly: true });
  try { return checkpoint(db); }
  finally { db.close(); }
}

async function ephemeralPort() {
  const listener = createServer();
  listener.listen(0,host);
  await once(listener,'listening');
  const { port } = listener.address();
  await new Promise((done,fail) => listener.close((error) => error ? fail(error) : done()));
  return port;
}

function configure(root,{ port,accounts,certificate,owner }) {
  writeFileSync(join(root,marker),owner,{ flag: 'wx',mode: 0o600 });
  const config = [
    'name=Disposable controller crash', 'host='+host, 'port='+port,
    'maxPlayers='+Object.keys(accounts).length, 'persistCharacters=true',
    'public=false', 'localAdmin=false', 'allowProfiles=false', 'simulationGame=', 'garbageGame=',
    ...(certificate ? ['tlsCert=loopback.crt','tlsKey=loopback.key'] : []),
  ];
  writeFileSync(join(root,'server.cfg'),config.join('\n')+'\n',{ flag: 'wx' });
  writeFileSync(join(root,'accounts.json'),JSON.stringify(accounts),{ flag: 'wx',mode: 0o600 });
  if (certificate) {
    writeFileSync(join(root,'loopback.crt'),certificate.cert,{ flag: 'wx',mode: 0o600 });
    writeFileSync(join(root,'loopback.key'),certificate.key,{ flag: 'wx',mode: 0o600 });
  }
}

async function ownedChild() {
  if (!process.connected || !process.send) throw Error('The dedicated fixture child requires a private IPC parent');
  const [request] = await once(process,'message');
  const root = realpathSync(process.cwd());
  const run = dirname(root) === scratch ? root : dirname(root);
  if (dirname(run) !== scratch || !basename(run).startsWith('mixed-crash-') ||
      (root !== run && basename(root) !== 'wrong-world') ||
      !worldPattern.test(request?.owner) || request.kind !== 'start' ||
      readFileSync(join(root,marker),'utf8') !== request.owner)
    throw Error('Unowned dedicated fixture directory');
  const { owner } = request;
  let app,stopping;
  function stop() {
    return stopping ??= (async () => {
      await app?.stop();
      if (process.connected) process.disconnect();
    })();
  }
  const shutdown = () => stop().catch((error) => {
    process.exitCode = 1;
    if (process.connected) {
      process.send({ kind: 'failed',owner,message: error.message });
      process.disconnect();
    }
  });
  process.once('disconnect',shutdown);
  app = await runDedicated(root);
  if (!process.connected) {
    // A parent can disappear while the dedicated listener is starting.
    await app.stop();
    return;
  }
  process.on('message',(next) => {
    if (next?.owner === owner && next.kind === 'stop') shutdown();
  });
  process.send({ kind: 'ready',owner,port: app.server.port,pid: process.pid });
}

function openPeer(profile,offered,expected) {
  let session;
  const peer = { id: profile.id,moves: 0,pongs: 0 };
  peer.send = (frame) => {
    if (peer.closed || !peer.welcome) return false;
    session.send(frame);
    return true;
  };
  peer.close = () => {
    peer.closed = true;
    session.close();
  };
  session = connect(profile,offered,(frame) => {
    if (frame.type === 'error' || frame.type === 'correction')
      throw Error('Dedicated peer rejected a frame ('+(frame.code ?? frame.type)+')');
    if (frame.type === 'welcome') {
      assert(!peer.welcome && frame.id === profile.id && worldPattern.test(frame.worldId) &&
        characterPattern.test(frame.characterId),'Unexpected dedicated admission');
      // The production transport authenticates the endpoint; this runner also
      // pins the persistent world before exposing any admitted client state.
      if (expected && frame.worldId !== expected.worldId) {
        peer.refusedWorld = frame.worldId;
        peer.close();
        return;
      }
      if (expected) {
        assert.equal(frame.characterId,expected.characterId);
        assert.equal(frame.restored,true);
        assert.deepEqual(pose(frame.spawn),expected.pose);
      }
      peer.welcome = frame;
    } else if (frame.type === 'state' && peer.welcome) {
      peer.state = frame;
    } else if (frame.type === 'pong' && peer.welcome) {
      peer.pongs++;
    }
  },(error) => {
    peer.closed = true;
    peer.disconnected = error.message === 'Server disconnected' || ['ECONNRESET','EPIPE','ECONNABORTED'].includes(error.code);
    if (!peer.disconnected) peer.error = error;
    peer.state = undefined;
    peer.welcome = undefined;
  });
  return peer;
}

export async function runMixedCrash({
  disposable,transport = 'tls',players = 4,signal,onPhase = () => {},
} = {}) {
  if (disposable !== true || !['tls','tcp'].includes(transport) ||
      !Number.isSafeInteger(players) || players < 2 || players > 32 || typeof onPhase !== 'function')
    throw Error('Use an opt-in disposable loopback TCP or TLS trial with 2 to 32 peers');
  signal?.throwIfAborted();
  for (const path of [dirname(scratch),scratch]) {
    if (!lstatSync(path,{ throwIfNoEntry: false })) mkdirSync(path);
    if (!physical(path)) throw Error('Crash trial scratch path must be a physical workspace directory');
  }
  if (realpathSync(scratch) !== scratch) throw Error('Unexpected crash trial scratch path');
  const root = mkdtempSync(join(scratch,'mixed-crash-'));
  const owned = [];
  const peers = [];
  const cleanupErrors = [];
  const owner = randomBytes(16).toString('hex');
  const stats = { transport,players,checks: [] };
  let db,result,failure;

  async function phase(name,detail) {
    stats.checks.push(name);
    signal?.throwIfAborted();
    const callback = () => onPhase(name,structuredClone(detail),{ signal });
    if (!signal) return callback();
    let abort;
    const canceled = new Promise((_,reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort',abort,{ once: true });
    });
    try { await Promise.race([Promise.resolve().then(callback),canceled]); }
    finally { signal.removeEventListener('abort',abort); }
    signal.throwIfAborted();
  }

  async function wait(label,check,{ cohort, timeout = 10_000, generation } = {}) {
    const deadline = performance.now()+timeout;
    for (;;) {
      signal?.throwIfAborted();
      if (generation?.error || generation?.exit) throw generation.error ?? Error('Dedicated child exited while waiting for '+label);
      for (const peer of cohort ?? []) {
        if (peer.error) throw Error(peer.id+': '+peer.error.message,{ cause: peer.error });
      }
      const value = check();
      if (value) return value;
      if (performance.now() >= deadline) throw Error('Timed out waiting for '+label);
      await sleep(20,undefined,{ signal });
    }
  }

  async function launch(directory,port) {
    const child = fork(executable,['--owned-child'],{
      cwd: directory,execArgv: [],env: { ...process.env,TEMP: scratch,TMP: scratch },
      stdio: ['ignore','ignore','pipe','ipc'],windowsHide: true,
    });
    const generation = { child,stderr: '' };
    owned.push(generation);
    generation.done = new Promise((resolveExit) => child.once('close',(code,exitSignal) => {
      generation.exit = { code,signal: exitSignal };
      resolveExit(generation.exit);
    }));
    child.stderr.on('data',(chunk) => { generation.stderr = (generation.stderr+chunk).slice(-1600); });
    child.on('error',(error) => { generation.error = error; });
    child.on('message',(message) => {
      if (message?.owner !== owner) return;
      if (message.kind === 'ready' && message.pid === child.pid && message.port === port) generation.ready = true;
      else if (message.kind === 'failed') generation.error = Error(message.message);
    });
    child.send({ kind: 'start',owner });
    try { await wait('the private dedicated listener',() => generation.ready,{ generation }); }
    catch (error) { throw Error(error.message+(generation.stderr ? '\n'+generation.stderr.trim() : ''),{ cause: error }); }
    return generation;
  }

  async function exitWithin(generation,timeout) {
    const timer = new AbortController();
    try { return await Promise.race([generation.done,sleep(timeout,undefined,{ signal: timer.signal })]); }
    finally { timer.abort(); }
  }

  async function stop(generation) {
    if (generation.exit) return generation.exit;
    if (generation.child.connected) {
      generation.child.send({ kind: 'stop',owner },() => {});
    }
    const clean = await exitWithin(generation,3000);
    if (clean) return clean;
    generation.child.kill('SIGKILL');
    if (!await exitWithin(generation,3000)) throw Error('Owned child could not be reaped');
    throw Error('Owned child required forced cleanup after stop');
  }

  function admit(profiles,offered,expected) {
    return profiles.map((profile,i) => {
      const peer = openPeer(profile,offered[i],expected?.[i]);
      peers.push(peer);
      return peer;
    });
  }

  function admitted(cohort,positions,ack) {
    return cohort.every((peer) => peer.welcome && peer.state?.players.length === cohort.length &&
      (ack === undefined || peer.state.ack === ack) &&
      cohort.every((other,i) => samePose(peer.state.players.find(({ id }) => id === other.id),positions[i])));
  }

  async function move(cohort,seq,positions,generation) {
    for (const [i,peer] of cohort.entries()) {
      const { x,y,z,yaw } = positions[i];
      assert(peer.send({ type: 'move',seq,x,y,z,yaw }));
      assert(peer.send({ type: 'ping' }));
      peer.moves++;
    }
    await wait('all acknowledged moves and replicated positions',() => admitted(cohort,positions,seq) &&
      cohort.every((peer) => peer.pongs >= peer.moves),{ cohort,generation });
  }

  try {
    const port = await ephemeralPort();
    const certificate = transport === 'tls' ? createCertificate(host) : undefined;
    const ids = Array.from({ length: players },(_,i) => 'bot'+String(i+1).padStart(2,'0'));
    const accounts = Object.fromEntries(ids.map((id) => [id,randomBytes(32).toString('hex')]));
    const profiles = ids.map((id) => ({
      host,port,id,token: accounts[id],caPem: certificate?.cert,build: PLAYTEST,run: randomUUID(),
    }));
    configure(root,{ port,accounts,certificate,owner });

    const first = await launch(root,port);
    const offered = ids.map((_,index) => cordonSpawn(index));
    const initial = admit(profiles,offered);
    await wait('fresh authenticated sessions',() => initial.every((p) => p.welcome && p.state),{ cohort: initial,generation: first });
    const spawns = initial.map((p) => pose(p.welcome.spawn));
    const worldId = initial[0].welcome.worldId;
    assert(initial.every((p) => !p.welcome.restored && p.welcome.worldId === worldId));
    assert.equal(new Set(initial.map((p) => p.welcome.characterId)).size,players);
    const saved = initial.map((peer,i) => ({ id: peer.id,characterId: peer.welcome.characterId,pose: spawns[i] }));
    for (let round=1;round<=4;round++) {
      for (const [i,row] of saved.entries()) {
        row.pose = { ...spawns[i],x: spawns[i].x+0.10*round,z: spawns[i].z+(i+1)/64,yaw: round/10 };
      }
      await move(initial,round,saved.map((row) => row.pose),first);
    }

    const expected = { worldId,characters: saved };
    db = new DatabaseSync(worldPath(root),{ readOnly: true });
    const verifyCheckpoint = () => wait('the committed identity and pose checkpoint',() =>
      JSON.stringify(checkpoint(db)) === JSON.stringify(expected),{ cohort: initial,generation: first });
    await verifyCheckpoint();
    const lastCheckpoint = performance.now();
    await phase('checkpointed',{ port,worldId,characters: saved });
    let tail = 5;
    // The mixed runner may hold this phase across a periodic save boundary.
    // Establish another committed move before the dirty-tail check if it did.
    if (performance.now()-lastCheckpoint >= 500) {
      for (const row of saved) row.pose = { ...row.pose,z: row.pose.z+0.0625 };
      await move(initial,tail++,saved.map((row) => row.pose),first);
      await verifyCheckpoint();
    }
    const dirty = saved.map((row) => ({ ...row.pose,z: row.pose.z+0.25 }));
    await move(initial,tail,dirty,first);
    assert.deepEqual(checkpoint(db),expected,'The tail move entered the checkpoint before the crash');
    // No stop request, socket close or SQLite close precedes the hard exit.
    const killedAt = performance.now();
    assert(first.child.kill('SIGKILL'),'The owned dedicated child could not be terminated');
    const crashed = await exitWithin(first,5000);
    assert(crashed && (crashed.signal === 'SIGKILL' ||
      (process.platform === 'win32' && Number.isInteger(crashed.code) && crashed.code !== 0)),'Expected a forced exit');
    db.close();
    db = undefined;
    await wait('all old sockets to observe the abrupt exit',() => initial.every((p) => p.disconnected),{ cohort: initial });
    assert(initial.every((p) => !p.state && !p.welcome && !p.send({ type: 'ping' })));
    assert.deepEqual(readCheckpoint(root),expected,'Persistent rows changed after the observed checkpoint');
    await phase('crashed',{ pid: first.child.pid,exit: crashed,closed: initial.length,checkpoint: saved });

    const second = await launch(root,port);
    // Wrong offered coordinates ensure the server supplies the checkpoint.
    const recovered = admit(profiles,dirty.map((p) => ({ ...p,x: p.x+12 })),saved.map((row) => ({ ...row,worldId })));
    await wait('fresh admission with the exact persisted cohort and zero sequence state',() =>
      admitted(recovered,saved.map((row) => row.pose),0),{ cohort: recovered,generation: second });
    const recoveryMs = Math.round(performance.now()-killedAt);
    const rejoined = recovered.map((p) => ({ id: p.id,characterId: p.welcome.characterId,pose: pose(p.welcome.spawn) }));
    assert.deepEqual(rejoined,saved);
    const next = saved.map((row) => ({ ...row.pose,x: row.pose.x+0.15 }));
    await move(recovered,1,next,second);
    await phase('recovered',{ pid: second.child.pid,worldId,characters: rejoined,recoveryMs });

    for (const peer of recovered) peer.close();
    assert.deepEqual(await stop(second),{ code: 0,signal: null });
    const recoveredCheckpoint = {
      worldId,characters: saved.map((row,i) => ({ ...row,pose: next[i] })),
    };
    assert.deepEqual(readCheckpoint(root),recoveredCheckpoint);
    const unrelated = join(root,'wrong-world');
    mkdirSync(unrelated);
    configure(unrelated,{ port,accounts,certificate,owner });
    const wrong = await launch(unrelated,port);
    const [pinned] = admit(profiles.slice(0,1),offered.slice(0,1),[{ ...saved[0],worldId }]);
    await wait('wrong-world refusal after an authenticated welcome',() => pinned.refusedWorld,{ cohort: [pinned],generation: wrong });
    assert(pinned.closed && !pinned.welcome && !pinned.state && !pinned.send({ type: 'move',seq: 1,x: 0,y: 0,z: 0 }));
    const wrongWorldId = readCheckpoint(unrelated).worldId;
    assert.equal(pinned.refusedWorld,wrongWorldId);
    assert.notEqual(wrongWorldId,worldId);
    await phase('wrong-world-refused',{ expectedWorldId: worldId,observedWorldId: wrongWorldId });
    assert.deepEqual(await stop(wrong),{ code: 0,signal: null });
    assert.deepEqual(readCheckpoint(root),recoveredCheckpoint);

    result = { ...stats,ok: true,port,worldId,wrongWorldId,crashed,disconnected: initial.length,
      crashedPid: first.child.pid,replacementPid: second.child.pid,
      checkpoint: saved,uncheckpointed: dirty,rejoined,firstRecoveredSequence: 1,recoveryMs };
  } catch (error) {
    failure = error;
  } finally {
    for (const peer of peers) {
      try { peer.close(); } catch (error) { cleanupErrors.push(error); }
    }
    try { db?.close(); } catch (error) { cleanupErrors.push(error); }
    const stopped = await Promise.allSettled(owned.map(stop));
    for (const outcome of stopped) if (outcome.status === 'rejected') cleanupErrors.push(outcome.reason);
    try {
      if (dirname(realpathSync(root)) !== scratch || !basename(root).startsWith('mixed-crash-'))
        throw Error('Refusing to remove an unexpected mixed crash directory');
      if (owned.some(({ exit }) => !exit)) throw Error('Retain the private fixture until its owned child exits');
      rmSync(root,{ recursive: true,force: true,maxRetries: 3 });
    } catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length) throw new AggregateError([...(failure ? [failure] : []),...cleanupErrors],'Mixed crash run or cleanup failed');
  if (failure) throw failure;
  return result;
}

if (import.meta.main) {
  if (process.argv[2] === '--owned-child') {
    await ownedChild();
  } else {
    const { values } = parseArgs({ options: {
      live: { type: 'boolean' },transport: { type: 'string' },players: { type: 'string' },
    } });
    if (!values.live) throw Error(usage);
    const control = new AbortController();
    const cancel = () => control.abort(Error('Mixed crash trial interrupted'));
    process.on('SIGINT',cancel);
    process.on('SIGTERM',cancel);
    try {
      const result = await runMixedCrash({ disposable: true,transport: values.transport,
        players: values.players === undefined ? undefined : Number(values.players),signal: control.signal });
      console.log(JSON.stringify(result));
    } finally {
      process.off('SIGINT',cancel);
      process.off('SIGTERM',cancel);
    }
  }
}
