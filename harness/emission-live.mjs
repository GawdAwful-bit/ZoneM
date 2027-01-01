import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { openWorkerEmissionObserver, stageWorkerEmissionObserver } from '../dedicated/worker-emission-observer.mjs';
import { createEmissionCoordinator } from '../src/emission-coordinator.mjs';
import { createPopulation } from '../src/population.mjs';

const workspace = fileURLToPath(new URL('../',import.meta.url));
const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const levels = [cordon,garbage];
const maxAgeMs = 4_000;
const resultName = 'emission-live.json';
const usage = 'Usage: node harness/emission-live.mjs --live STOPPED_GAME NEW_RUN_DIRECTORY';
const entry = (path) => lstatSync(path,{ throwIfNoEntry: false });

function within(root,path) {
  const rel = relative(root,path);
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep);
}

function physicalDirectory(root,path) {
  if (!entry(root)?.isDirectory()) return false;
  let current = root;
  for (const part of relative(root,path).split(sep).filter(Boolean)) {
    current = join(current,part);
    if (!entry(current)?.isDirectory()) return false;
  }
  return true;
}

function paths(options) {
  const { live,source,destination } = options ?? {};
  if (live !== true || typeof source !== 'string' || !source ||
      typeof destination !== 'string' || !destination) throw Error(usage);
  const requested = resolve(source);
  const proposed = resolve(destination);
  const privateRoot = join(workspace,'.local');
  if (!within(privateRoot,requested) || !within(privateRoot,proposed))
    throw Error('Use source and run directories under the workspace .local');
  if (!physicalDirectory(privateRoot,requested) || !physicalDirectory(privateRoot,dirname(proposed)))
    throw Error('Expected a physical stopped Game and an existing run parent');
  const game = realpathSync(requested);
  const root = join(realpathSync(dirname(proposed)),basename(proposed));
  if (!within(privateRoot,game) || !within(privateRoot,root) || root === game || within(game,root) || entry(root) ||
      entry(join(game,'.zonem-host.lock')))
    throw Error('Choose a new private run directory outside the stopped Game');
  return { game,root };
}

function readOptional(path,limit) {
  try {
    const stat = entry(path);
    if (stat?.isFile() && stat.size <= limit) return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

function alive(worker,level) {
  if (worker.child.exitCode != null || worker.child.signalCode != null) throw Error(level+' worker exited');
  const failure = readOptional(join(worker.dir,'worker-error.txt'),2048);
  if (failure) throw Error(level+' worker reported '+failure.trim());
}

function nativeTimeAfter(a,b) {
  for (let i=0;i<a.length;i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function proof(frame) {
  const { level,epoch,lease,sequence,gameTime,emission,psiStorm } = frame;
  return { level,epoch,lease,sequence,gameTime,emission,psiStorm };
}

export async function runEmissionLive(options,{
  signal,progress = () => {},provision = provisionWorker,start = startWorker,
  stage = stageWorkerEmissionObserver,observe = openWorkerEmissionObserver,
  now = () => performance.now(),pause = sleep,
} = {}) {
  const { game,root } = paths(options);
  signal?.throwIfAborted();
  mkdirSync(root);
  const reportPath = join(root,resultName);
  const report = { ok: false,root,checks: [],workers: {} };
  const slots = [];
  const cleanupErrors = [];
  let detach,failure;
  function mark(message) {
    report.checks.push(message);
    progress(message);
  }

  async function wait(label,timeout,read) {
    const deadline = now()+timeout;
    while (now() < deadline) {
      signal?.throwIfAborted();
      const value = read();
      if (value) return value;
      await pause(100,undefined,{ signal });
    }
    throw Error('Timed out waiting for '+label);
  }

  async function boot(level) {
    signal?.throwIfAborted();
    const workerRoot = join(root,level);
    const slot = { level,root: workerRoot };
    slots.push(slot);
    assert.equal(provision(game,workerRoot),workerRoot);
    slot.unstage = stage(workerRoot,{ disposable: true });
    slot.worker = await start(workerRoot,{ level,persist: true });
    const { worker } = slot;
    report.workers[level] = { pid: worker.child.pid,root: workerRoot };
    const population = createPopulation(level);
    let firstPopulation = false;
    await wait(level+' native population frames',120_000,() => {
      alive(worker,level);
      if (!population.ingest(readOptional(join(worker.dir,'population-out.txt'),2*1024*1024),now())) return;
      if (firstPopulation) return true;
      firstPopulation = true;
    });
    // In a fresh native game the stock save hooks initialize _state_loaded
    // for both managers. Use the real worker snapshot, then wait for the
    // stock update loop to publish a fresh paired observation.
    const { stem } = await worker.snapshot();
    signal?.throwIfAborted();
    assert(typeof stem === 'string' && stem.length,'Expected a committed stock worker checkpoint');
    report.workers[level].bootstrapCheckpoint = stem;
    slot.observer = observe(worker,{ disposable: true,level,maxFileAgeMs: maxAgeMs });
    return slot;
  }

  function publish(slot) {
    const sample = slot.observer.poll();
    if (sample?.status === 'ready') slot.latest = sample;
    return sample;
  }

  const coordinator = createEmissionCoordinator({ enabled: true,sourceLevel: cordon,levels,maxAgeMs,now });
  const readyView = (level) => {
    const view = coordinator.view(level);
    if (view?.status === 'ready') return view;
  };

  try {
    const source = await boot(cordon);
    let replay;
    detach = coordinator.attachSource({
      ...source.observer,
      poll() {
        const sample = publish(source);
        return replay ?? sample;
      },
    });
    const initial = await wait(cordon+' stock schedules',20_000,() => {
      alive(source.worker,cordon);
      coordinator.poll();
      if (readyView(cordon)) return source.latest;
    });
    const first = await wait(cordon+' advancing hazard heartbeat',15_000,() => {
      alive(source.worker,cordon);
      coordinator.poll();
      const current = source.latest;
      if (readyView(cordon) && current.sequence > initial.sequence &&
          nativeTimeAfter(current.gameTime,initial.gameTime)) return current;
    });
    report.workers[cordon].initial = proof(initial);
    report.workers[cordon].advanced = proof(first);
    mark('Cordon published both stock schedules before Garbage started');

    const peer = await boot(garbage);
    assert.notEqual(peer.observer.epoch,source.observer.epoch,'Workers must have independent native boot epochs');
    assert.throws(() => coordinator.attachSource(peer.observer),/configured worker level/);
    const peerInitial = await wait(garbage+' stock schedules',20_000,() => {
      alive(peer.worker,garbage);
      coordinator.poll();
      const current = publish(peer);
      if (current?.status === 'ready') return current;
    });
    const late = await wait('late Garbage map read and local heartbeat',15_000,() => {
      alive(source.worker,cordon);
      alive(peer.worker,garbage);
      coordinator.poll();
      const current = publish(peer);
      const admitted = readyView(garbage);
      if (admitted && current?.status === 'ready' && current.sequence > peerInitial.sequence &&
          nativeTimeAfter(current.gameTime,peerInitial.gameTime) && source.latest.sequence > first.sequence)
        return admitted;
    });
    assert.deepEqual(late,readyView(cordon));
    assert.equal(late.source.epoch,source.observer.epoch);
    report.workers[garbage].initial = proof(peerInitial);
    report.workers[garbage].advanced = proof(peer.latest);
    report.lateMap = { level: garbage,authority: late };
    mark('Late Garbage admission read Cordon state while its separate native feed advanced');

    replay = source.latest;
    const replayed = proof(replay);
    const previousPeer = peer.latest.sequence;
    const stale = await wait('unavailable view after replaying one held Cordon observation',maxAgeMs+4_000,() => {
      alive(source.worker,cordon);
      alive(peer.worker,garbage);
      coordinator.poll();
      const currentPeer = publish(peer);
      const view = coordinator.view(garbage);
      if (view.status === 'unavailable' && currentPeer?.status === 'ready' && currentPeer.sequence > previousPeer &&
          source.latest.sequence > replayed.sequence) return view;
    });
    assert.deepEqual(stale,coordinator.view(cordon));
    assert(!Object.hasOwn(stale,'emission') && !Object.hasOwn(stale,'psiStorm'));
    report.stale = { replayed,sourceSequence: source.latest.sequence,
      garbageSequence: peer.latest.sequence,view: stale };
    mark('Repeated Cordon frames expired without switching authority or reporting an event end');

    replay = undefined;
    const restored = await wait('restored Cordon feed',10_000,() => {
      alive(source.worker,cordon);
      coordinator.poll();
      return readyView(garbage);
    });
    assert(restored.revision > stale.revision);
    assert.equal(restored.source.epoch,source.observer.epoch);
    source.observer.close();
    assert.equal(source.observer.poll().status,'detached');
    coordinator.poll();
    const disconnected = coordinator.view(garbage);
    assert.equal(disconnected.status,'unavailable');
    assert(disconnected.revision > restored.revision);
    assert.deepEqual(disconnected,coordinator.view(cordon));
    alive(source.worker,cordon);
    alive(peer.worker,garbage);
    report.disconnect = { restored,disconnected,workersStillRunning: true };
    mark('Closing the live Cordon observer revoked both map views while both workers stayed running');

    const oldLease = source.observer.lease;
    detach();
    source.observer = observe(source.worker,{ disposable: true,level: cordon,maxFileAgeMs: maxAgeMs });
    assert.notEqual(source.observer.lease,oldLease,'A late observer must obtain a new native lease');
    assert.equal(source.observer.epoch,restored.source.epoch,'Late observation must keep the same native process');
    detach = coordinator.attachSource(source.observer);
    const reattached = await wait('new observer on the running Cordon boot',15_000,() => {
      alive(source.worker,cordon);
      coordinator.poll();
      return readyView(garbage);
    });
    assert.equal(reattached.source.epoch,restored.source.epoch);
    report.lateObserver = { retiredLease: oldLease,lease: source.observer.lease,view: reattached };
    await source.worker.stop();
    source.stopped = true;
    const exited = source.observer.poll();
    assert.equal(exited.status,'detached');
    coordinator.poll();
    const afterExit = coordinator.view(garbage);
    assert.equal(afterExit.status,'unavailable');
    const exitPeer = publish(peer);
    const peerSequenceAtExit = Math.max(previousPeer,exitPeer?.sequence ?? 0,peer.latest.sequence);
    const afterPeer = await wait('Garbage heartbeat after Cordon shutdown',15_000,() => {
      alive(peer.worker,garbage);
      const current = publish(peer);
      if (current?.status === 'ready' && current.sequence > peerSequenceAtExit) return current;
    });
    report.sourceExit = { observer: exited.status,view: afterExit,peerSequenceAtExit,garbage: proof(afterPeer) };
    mark('A fresh observer joined the same Cordon boot and detected its exit while Garbage kept publishing');
  } catch (error) {
    failure = error;
    report.failure = error.message;
  } finally {
    detach?.();
    const clean = async (fn) => {
      try { await fn?.(); } catch (error) { cleanupErrors.push(error); }
    };
    for (const slot of slots) await clean(() => slot.observer?.close());
    const stopped = await Promise.allSettled(slots.map(async (slot) => {
      if (!slot.stopped) await slot.worker?.stop();
    }));
    for (const [i,result] of stopped.entries()) {
      if (result.status === 'rejected') cleanupErrors.push(result.reason);
      else await clean(slots[i].unstage);
    }
    report.ok = !failure && !cleanupErrors.length;
    if (cleanupErrors.length) report.cleanupErrors = cleanupErrors.map((error) => error.message);
    await clean(() => writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{ flag: 'wx' }));
  }
  if (cleanupErrors.length)
    throw new AggregateError([...(failure ? [failure] : []),...cleanupErrors],'Emission live run or cleanup failed');
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const { values,positionals } = parseArgs({
    options: { live: { type: 'boolean' } },allowPositionals: true,
  });
  if (positionals.length !== 2 || !values.live) throw Error(usage);
  const [source,destination] = positionals;
  const control = new AbortController();
  const cancel = () => control.abort(Error('Native emission run interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const report = await runEmissionLive({ live: true,source,destination },{
      signal: control.signal,progress: console.log,
    });
    console.log('Evidence written to '+join(report.root,resultName));
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
