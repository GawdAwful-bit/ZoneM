import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync,readFileSync,realpathSync,writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { basename,dirname,isAbsolute,join,relative,sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath,pathToFileURL } from 'node:url';

const executable = fileURLToPath(import.meta.url);
const proxy = new URL('./mixed-hard-stop-worker.mjs',import.meta.url).href;
const markerName = '.mixed-hard-stop';
const expectedLevels = ['l01_escape','l02_garbage'];
const worldPattern = /^[a-f0-9]{32}$/;
const idPattern = /^[a-f0-9-]{36}$/;
const playerPattern = /^[A-Za-z0-9_-]{1,40}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const entry = (file) => lstatSync(file,{ throwIfNoEntry: false });
const coordinates = ({ level,x,y,z,yaw }) => ({ level,x,y,z,yaw });

function localPath(root,path) {
  if (typeof path !== 'string' || !path) return false;
  const difference = relative(root,path);
  return difference && difference !== '..' && !difference.startsWith('..'+sep) && !isAbsolute(difference);
}

function send(child,frame) {
  if (!child.connected) return false;
  child.send(frame,() => {});
  return true;
}

async function childMain() {
  if (!process.connected) throw Error('The mixed controller requires its IPC playtest parent');
  const [start] = await once(process,'message');
  const root = realpathSync(process.cwd());
  if (basename(root) !== 'private-server' || start?.kind !== 'start' ||
      typeof start.owner !== 'string' || readFileSync(join(root,markerName),'utf8') !== start.owner)
    throw Error('Unowned mixed controller root');
  const entryUrl = start.workerCrash === true ? new URL('../dedicated/server.mjs',import.meta.url).href :
    pathToFileURL(join(root,'server.mjs')).href;
  const workerUrl = new URL('./worker.mjs',entryUrl).href;
  const hooks = registerHooks({
    resolve(specifier,context,next) {
      const result = next(specifier,context);
      if (context.parentURL === entryUrl && result.url === workerUrl) return { url: proxy,shortCircuit: true };
      return result;
    },
  });
  let app,timer,stopping;
  function publish() {
    if (app && process.connected && !stopping) {
      const { rss,heapUsed } = process.memoryUsage();
      const { user,system } = process.cpuUsage();
      process.send({ kind: 'sample',stats: app.server.stats(),players: app.server.getPlayers(),
        process: { rssBytes: rss,heapUsedBytes: heapUsed,cpuUserUs: user,cpuSystemUs: system } },() => {});
    }
  }
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    try { await app?.stop(); }
    catch (error) {
      process.exitCode = 1;
      if (process.connected) process.send({ kind: 'error',message: error.message });
    } finally {
      hooks.deregister();
      if (process.connected) process.disconnect();
    }
  }
  process.once('disconnect',() => { void stop(); });
  try {
    const { run,loadConfig } = await import(entryUrl);
    const cfg = loadConfig(root);
    if (cfg.host !== '127.0.0.1' || cfg.port !== start.port || cfg.public || cfg.allowProfiles ||
        cfg.persistCharacters !== true || cfg.persistSimulation !== true || cfg.nativeLootReceipts || cfg.npcCombat ||
        cfg.database !== join(root,'data','world.sqlite') || cfg.simulationGame !== start.workers.l01_escape ||
        cfg.garbageGame !== start.workers.l02_garbage || cfg.agropromGame || cfg.darkscapeGame ||
        Object.keys(cfg.additionalWorkers).length || ![cfg.accounts,cfg.log,cfg.tlsKey,cfg.tlsCert].every(path=>localPath(root,path)) ||
        (start.workerCrash === true && (cfg.snapshotSeconds !== 3600 || !cfg.tlsKey || !cfg.tlsCert)))
      throw Error('Mixed controller requires a private persistent TLS package with the owned workers');
    app = await run(root);
    if (stopping || !process.connected) { await app.stop(); return; }
    process.on('message',(msg) => {
      if (msg?.kind === 'stop') void stop();
      if (msg?.kind === 'protect' && !stopping) {
        try {
          if (!app.server.onPlaytest({ id: msg.id,action: 'god',value: 'on' }))
            throw Error('Owned controller rejected observer protection');
          publish();
        } catch (error) { if (process.connected) process.send({ kind: 'error',message: error.message }); }
      }
    });
    process.send({ kind: 'ready',port: app.server.port,pid: process.pid });
    publish();
    timer = setInterval(publish,50);
    timer.unref();
  } catch (error) {
    if (process.connected) process.send({ kind: 'error',message: error.message });
    await stop();
    process.exitCode = 1;
  }
}

// worker.stop() and startWorker() independently validate the save fingerprints.
// Record bounded manifest evidence and check every named file before relaunch.
export function inspectMixedWorkerCheckpoint(path,level) {
  const directory = join(path,'appdata','zonem_saves');
  const filename = join(directory,'zonem-'+level+'.json');
  const stat = entry(filename);
  if (!stat) return { status: 'missing-manifest',level };
  if (!stat.isFile() || stat.size > 2048) return { status: 'invalid-manifest',level };
  let manifest;
  try { manifest = JSON.parse(readFileSync(filename,'utf8')); }
  catch { return { status: 'invalid-manifest',level }; }
  const { stem,version,companion } = manifest ?? {};
  if (version !== 1 || manifest.level !== level || typeof stem !== 'string' ||
      !new RegExp('^zonem_'+level+'_[a-f0-9]{32}$').test(stem))
    return { status: 'invalid-manifest',level };
  for (const [digest,extension] of [[manifest,'.scop'],[companion,'.scoc']]) {
    if (extension === '.scoc' && digest === null) continue;
    if (!Number.isSafeInteger(digest?.size) || digest.size < 1 || !hashPattern.test(digest.sha256))
      return { status: 'invalid-manifest',level,stem };
    const saved = entry(join(directory,stem+extension));
    if (!saved?.isFile() || saved.size !== digest.size)
      return { status: saved ? 'invalid-save' : 'missing-save',level,stem,extension };
  }
  return { status: 'present',level,stem,sha256: manifest.sha256,companion: companion?.sha256 ?? null };
}

function playerCheckpoint(database,worldId,ids) {
  if (!entry(database)?.isFile()) throw Error('Player checkpoint database is missing');
  const db = new DatabaseSync(database,{ readOnly: true });
  try {
    assert.equal(db.prepare("SELECT value FROM world_meta WHERE key='world_id'").get()?.value,worldId,
      'Player checkpoint belongs to another world');
    const read = db.prepare('SELECT character_id AS characterId,level,x,y,z,yaw FROM characters WHERE player=?');
    return Object.fromEntries(ids.map((id) => {
      const row = read.get(id);
      if (!idPattern.test(row?.characterId) || !expectedLevels.includes(row.level) ||
          ![row.x,row.y,row.z,row.yaw].every(Number.isFinite)) throw Error('Missing committed character checkpoint for '+id);
      return [id,{ characterId: row.characterId,pose: coordinates(row) }];
    }));
  } finally { db.close(); }
}

async function within(promise,ms,signal) {
  const cancel = new AbortController();
  const deadline = signal ? AbortSignal.any([signal,cancel.signal]) : cancel.signal;
  try { return await Promise.race([promise,sleep(ms,undefined,{ signal: deadline })]); }
  catch (error) { signal?.throwIfAborted(); throw error; }
  finally { cancel.abort(); }
}

export function createMixedHardStop({
  disposable,root,workers,database,port,ids,observerIds,signal,nativeStart,evidence = {},workerCrash,
} = {}) {
  if (disposable !== true || typeof nativeStart !== 'function' || !Array.isArray(ids) || ids.length < 2 ||
      new Set(ids).size !== ids.length || ids.some((id) => !playerPattern.test(id)) ||
      !Array.isArray(observerIds) || observerIds.some((id) => !ids.includes(id)) ||
      !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Expected isolated mixed hard-stop configuration');
  if (basename(root) !== 'private-server' || realpathSync(root) !== root ||
      database !== join(root,'data','world.sqlite')) throw Error('Expected the private playtest world');
  const workerParent = join(dirname(root),'mixed-crash-workers');
  const paths = new Map(expectedLevels.map((level) => {
    const path = workers?.[level];
    if (path !== join(workerParent,level) || realpathSync(path) !== path ||
        !entry(join(path,'.zonem-host'))?.isFile() || entry(join(path,'.zonem-host.lock')) || entry(join(path,'appdata')))
      throw Error('Expected new isolated managed worker for '+level);
    return [level,path];
  }));
  const owner = randomUUID();
  writeFileSync(join(root,markerName),owner,{ flag: 'wx' });
  const records = new Map();
  const operations = new Set();
  const expectedBoot = new Map();
  let current,checkpoint,closing;
  evidence.controllers = [];
  evidence.workerBoots = [];

  function stopWorker(record) {
    return record.stopping ??= Promise.resolve().then(() => record.worker.stop());
  }

  function releaseWorker(record) {
    return workerCrash ? workerCrash.cleanup(record,() => stopWorker(record)) : stopWorker(record);
  }

  async function workerOperation(generation,msg) {
    if (generation !== current || generation.dead || generation.draining)
      throw Error('Worker request from an inactive controller');
    if (msg.action === 'start') {
      const { options,path } = msg;
      const level = options?.level;
      if (!paths.has(level) || paths.get(level) !== path || options.persist !== true ||
          options.recoverReceipts || options.authorizeBoot || options.squadEnrollment)
        throw Error('Unexpected worker request from the private controller');
      if (records.has(level)) throw Error('A native worker is still owned for '+level);
      const expected = expectedBoot.get(level);
      if (expected) {
        const actual = inspectMixedWorkerCheckpoint(path,level);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          evidence.refusal = { code: 'MIXED_CRASH_WORKER_CHECKPOINT_CHANGED',level,expected,actual };
          throw Error('Worker checkpoint changed before recovery '+JSON.stringify(evidence.refusal));
        }
      }
      const record = { id: randomUUID(),generation,level,path };
      records.set(level,record);
      try {
        await workerCrash?.beforeBoot(record,expected);
        const worker = record.worker = await nativeStart(path,options);
        const { child,dir,clockEpoch,squadEpoch,squadEnrollment,receiptEpoch } = worker;
        const epoch = readFileSync(join(dir,'worker-epoch.txt'),'utf8').trim();
        assert.match(epoch,/^\d{29}$/);
        evidence.workerBoots.push({ level,epoch,pid: child.pid,checkpoint: expected?.stem ?? null });
        child.once('close',(code,signal) => send(generation.child,{ kind: 'worker-exit',id: record.id,code,signal }));
        await workerCrash?.afterBoot(record,epoch,expected);
        return { id: record.id,pid: child.pid,exitCode: child.exitCode,signalCode: child.signalCode,
          dir,clockEpoch,squadEpoch,squadEnrollment,receiptEpoch };
      } catch (error) {
        if (!record.worker) records.delete(level);
        throw error;
      }
    }
    const record = [...records.values()].find(({ id }) => id === msg.id);
    if (!record?.worker || record.generation !== generation) throw Error('Unknown owned native worker');
    if (msg.action === 'snapshot') {
      if (workerCrash) throw Error('Automatic snapshots are fenced in the two-worker crash trial');
      return record.worker.snapshot();
    }
    if (msg.action === 'stop') {
      await releaseWorker(record);
      records.delete(record.level);
      return;
    }
    throw Error('Unknown mixed worker operation');
  }

  async function start(startSignal = signal) {
    startSignal?.throwIfAborted();
    if (closing || (current && !current.dead)) throw Error('A mixed controller is already running');
    const child = fork(executable,['--controller'],{ cwd: root,execArgv: [],
      windowsHide: true,stdio: ['ignore','ignore','pipe','ipc'] });
    const generation = current = { child,stats: {online:0},players: [],logs: '',dead:false };
    evidence.controllers.push({ pid: child.pid });
    const ready = Promise.withResolvers();
    generation.done = new Promise((resolve) => child.once('close',(code,exitSignal) => {
      generation.dead = true;
      generation.exit = { code,signal: exitSignal };
      generation.players = [];
      generation.stats = { ...generation.stats,online: 0 };
      ready.resolve(false);
      resolve(generation.exit);
    }));
    child.stderr.on('data',(chunk) => { generation.logs = (generation.logs+chunk).slice(-1400); });
    child.on('error',(error) => { generation.error = error; ready.resolve(false); });
    child.on('message',(msg) => {
      if (msg?.kind === 'sample' && !generation.dead) {
        generation.stats = msg.stats;
        generation.players = msg.players;
        generation.process = msg.process;
      } else if (msg?.kind === 'ready' && msg.port === port && msg.pid === child.pid) {
        ready.resolve(true);
      } else if (msg?.kind === 'error') {
        generation.error = Error(msg.message);
        ready.resolve(false);
      } else if (msg?.kind === 'worker-request') {
        const operation = workerOperation(generation,msg).then(
          (value) => send(child,{ kind: 'worker-reply',request: msg.request,value }),
          (error) => send(child,{ kind: 'worker-reply',request: msg.request,error: error.message }),
        );
        operations.add(operation);
        void operation.finally(() => operations.delete(operation));
      }
    });
    send(child,{ kind: 'start',owner,port,workers: Object.fromEntries(paths),workerCrash: Boolean(workerCrash) });
    if (!await within(ready.promise,125_000,startSignal))
      throw generation.error ?? Error('Owned dedicated controller failed to start '+generation.logs.trim());
    const view = {
      port,
      stats: () => generation.stats,
      controllerProcess: () => generation.process && { pid: child.pid,...generation.process },
      getPlayers: () => {
        if (generation.error && !generation.dead) throw generation.error;
        return generation.players;
      },
      onPlaytest({ id,action,value }) {
        return !generation.dead && !generation.error && observerIds.includes(id) && action === 'god' && value === 'on' &&
          send(child,{ kind: 'protect',id });
      },
    };
    return view;
  }

  async function restart({ worldId,signal: restartSignal }) {
    if (!worldPattern.test(worldId) || !current || current.dead || current.draining || checkpoint)
      throw Error('Expected one active private controller crash with a pinned world');
    restartSignal?.throwIfAborted();
    const generation = current;
    if (workerCrash && operations.size) throw Error('Native worker RPC is still in flight');
    generation.draining = true;
    const workersAtCut = [...records.values()];
    if (workerCrash) await workerCrash.preflight(workersAtCut);
    restartSignal?.throwIfAborted();
    if (!generation.child.kill('SIGKILL')) throw Error('Could not terminate the owned dedicated controller');
    const workerExits = workerCrash?.cut(workersAtCut);
    // Reap the workers even if the controller exit cannot be confirmed.
    const nativeExits = workerExits ? await Promise.allSettled([workerExits]) : [];
    const exit = await within(generation.done,5_000);
    if (!exit || (exit.signal !== 'SIGKILL' && !(process.platform === 'win32' && exit.code)))
      throw Error('Owned dedicated controller did not report a hard exit');
    evidence.hardExit = { pid: generation.child.pid,...exit };
    await Promise.allSettled(operations);
    const workersAtExit = [...records.values()];
    if (workerCrash && nativeExits[0].status === 'rejected') throw nativeExits[0].reason;
    const saved = workerCrash ? nativeExits[0].value : await Promise.all(workersAtExit.map(async (record) => {
      const before = inspectMixedWorkerCheckpoint(record.path,record.level);
      let shutdownError;
      try {
        if (!record.worker) throw Error('Native startup did not complete');
        await stopWorker(record);
      } catch (error) { shutdownError = error.message; }
      const after = inspectMixedWorkerCheckpoint(record.path,record.level);
      return { before,after,...(shutdownError && { shutdownError }) };
    }));
    evidence.workerCheckpoints = saved;
    const missing = saved.find(({ before,after,shutdownError }) => shutdownError || after.status !== 'present' ||
      (workerCrash ? before.stem !== after.stem : before.stem === after.stem));
    if (!saved.some(({ after }) => after.level === 'l01_escape') || missing) {
      evidence.refusal = { code: 'MIXED_CRASH_MISSING_WORKER_CHECKPOINT',
        level: missing?.after.level ?? 'l01_escape',
        reason: !missing ? 'worker-not-owned' : missing.shutdownError ? 'shutdown-failed' :
          missing.after.status === 'present' ? 'unchanged-manifest' : missing.after.status };
      throw Error('MIXED_CRASH_MISSING_WORKER_CHECKPOINT '+JSON.stringify({ ...evidence.refusal,...missing }));
    }
    for (const { after } of saved) expectedBoot.set(after.level,after);
    records.clear();
    try { checkpoint = playerCheckpoint(database,worldId,ids); }
    catch (error) {
      evidence.refusal = { code: 'MIXED_CRASH_PLAYER_CHECKPOINT',message: error.message };
      throw error;
    }
    evidence.playerCheckpoint = { worldId,characters: checkpoint };
    restartSignal?.throwIfAborted();
    return start(restartSignal);
  }

  function verifyWelcome(welcome) {
    const row = checkpoint?.[welcome?.id];
    assert(row && welcome.restored,'Missing recovered participant checkpoint');
    assert.equal(welcome.worldId,evidence.playerCheckpoint.worldId,'Recovered connection joined another world');
    assert.equal(welcome.characterId,row.characterId,'Recovered character identity changed');
    assert.deepEqual(coordinates(welcome.spawn),row.pose,'Recovered server spawn differs from the committed checkpoint');
    (evidence.verifiedWelcomes ??= {})[welcome.id] = true;
  }

  function close() {
    return closing ??= (async () => {
      const errors = [];
      if (current && !current.dead) {
        send(current.child,{ kind: 'stop' });
        const clean = await within(current.done,42_000);
        if (!clean) {
          current.child.kill('SIGKILL');
          await within(current.done,5_000);
          errors.push(Error('Owned dedicated child required forced cleanup'));
        } else if (clean.code !== 0 || clean.signal) errors.push(current.error ?? Error('Dedicated child failed graceful cleanup'));
      }
      await Promise.allSettled(operations);
    const stopped = await Promise.allSettled([...records.values()].filter(({ worker }) => worker).map(releaseWorker));
      for (const result of stopped) if (result.status === 'rejected') errors.push(result.reason);
      if (errors.length) throw new AggregateError(errors,'Owned mixed controller or native worker cleanup failed');
    })();
  }

  return { start,restart,verifyWelcome,close,
    ...(workerCrash && { workersReady: () => !current?.dead && !operations.size && records.size === paths.size &&
      [...records.values()].every(record => record.generation === current && record.worker?.child.exitCode === null &&
        record.worker.child.signalCode === null), checkpointWorkers: () => {
      if (!current || current.dead || current.draining || operations.size) throw Error('Expected two idle native workers');
      return workerCrash.capture([...records.values()]);
    } }),
  };
}

if (import.meta.main && process.argv[2] === '--controller') await childMain();
