import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { prepareWorkerEmissionFollower } from '../dedicated/emission-follower.mjs';
import { openWorkerEmissionObserver, stageWorkerEmissionObserver } from '../dedicated/worker-emission-observer.mjs';
import { provisionWorker, startWorker } from '../dedicated/worker.mjs';
import { createEmissionCoordinator } from '../src/emission-coordinator.mjs';
import { createPopulation } from '../src/population.mjs';

const privateRoot = fileURLToPath(new URL('../.local/',import.meta.url));
const sourceLevel = 'l01_escape';
const followerLevel = 'l02_garbage';
const usage = 'Usage: node harness/emission-follower-live.mjs --live STOPPED_GAME NEW_RUN_DIRECTORY';
const entry = (path) => lstatSync(path,{ throwIfNoEntry: false });

function physicalChild(path) {
  const rel = relative(privateRoot,path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..'+sep) || !entry(privateRoot)?.isDirectory()) return false;
  let dir = privateRoot;
  for (const part of rel.split(sep).filter(Boolean)) {
    dir = join(dir,part);
    if (!entry(dir)?.isDirectory()) return false;
  }
  return true;
}

function read(path,limit) {
  try {
    const stat = entry(path);
    if (stat?.isFile() && stat.size <= limit) return readFileSync(path,'utf8');
  } catch (error) {
    if (!['ENOENT','EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}

function healthy(worker) {
  if (worker.child.exitCode != null || worker.child.signalCode != null) throw Error('Native emission worker exited');
  const error = read(join(worker.dir,'worker-error.txt'),2048);
  if (error) throw Error(error);
}

export async function runEmissionFollowerLive({
  live,source,destination,
} = {}, {
  signal,progress = () => {},provision = provisionWorker,start = startWorker,stageObserver = stageWorkerEmissionObserver,
  prepareFollower = prepareWorkerEmissionFollower,openObserver = openWorkerEmissionObserver,
  now = () => performance.now(),pause = sleep,
} = {}) {
  if (live !== true || !source || !destination) throw Error(usage);
  const requested = resolve(source), proposed = resolve(destination);
  if (!physicalChild(requested) || !physicalChild(dirname(proposed)) ||
      requested === resolve(privateRoot) || proposed === resolve(privateRoot)) throw Error(usage);
  const game = realpathSync(requested), root = join(realpathSync(dirname(proposed)),basename(proposed));
  const fromGame = relative(game,root);
  if (!fromGame || (!isAbsolute(fromGame) && fromGame !== '..' && !fromGame.startsWith('..'+sep)) ||
      entry(root) || entry(join(game,'.zonem-host.lock'))) throw Error('Use a new private run outside the stopped Game');
  signal?.throwIfAborted();
  mkdirSync(root);
  const report = { ok: false,root,checks: [],workers: {} };
  const slots = [];
  const coordinator = createEmissionCoordinator({
    enabled: true,sourceLevel,levels: [sourceLevel,followerLevel],now,
  });
  let observer,detach,failure;
  const errors = [];

  async function wait(label,timeout,fn) {
    const deadline = now()+timeout;
    while (now() < deadline) {
      signal?.throwIfAborted();
      const current = fn();
      if (current) return current;
      await pause(100,undefined,{ signal });
    }
    throw Error('Timed out waiting for '+label);
  }

  function mark(message) {
    report.checks.push(message);
    progress(message);
  }

  async function boot(level,stage) {
    const path = join(root,level);
    assert.equal(provision(game,path),path);
    const native = stage(path);
    const slot = { native };
    slots.push(slot);
    const worker = slot.worker = await start(path,{ level,persist: true,authorizeBoot: native.authorizeBoot });
    const population = createPopulation(level);
    let seen = false;
    await wait(level+' advancing native population',120_000,() => {
      healthy(worker);
      if (population.ingest(read(join(worker.dir,'population-out.txt'),2*1024*1024),now())) {
        if (seen) return true;
        seen = true;
      }
    });
    const { stem } = await worker.snapshot();
    assert(stem,'Expected a committed stock worker bootstrap checkpoint');
    report.workers[level] = { pid: worker.child.pid,bootstrapCheckpoint: stem };
    return slot;
  }

  function connectAuthority(worker) {
    observer = openObserver(worker,{ disposable: true,level: sourceLevel });
    detach = coordinator.attachSource(observer);
  }

  function authoritativeView() {
    coordinator.poll();
    const view = coordinator.view(followerLevel);
    if (view.status === 'ready') return view;
  }

  try {
    const authority = await boot(sourceLevel,(path) => ({
      close: stageObserver(path,{ disposable: true }),
    }));
    connectAuthority(authority.worker);
    const first = await wait('Cordon manager schedules',20_000,authoritativeView);
    const follower = await boot(followerLevel,(path) => prepareFollower(path,{
      enabled: true,disposable: true,level: followerLevel,source: first.source,
    }));
    const channel = follower.native.connect(follower.worker);

    async function send(view) {
      const sequence = channel.publish(view);
      return wait('native follower acknowledgement '+sequence,3_500,() => {
        healthy(follower.worker);
        return channel.report(sequence);
      });
    }

    async function apply(view) {
      const ack = await send(view);
      assert.equal(ack.status,'applied');
      assert.deepEqual(ack.emission.schedule,view.emission.schedule);
      assert.deepEqual(ack.psiStorm.schedule,view.psiStorm.schedule);
      return ack;
    }

    const fresh = await wait('fresh Cordon schedules after Garbage bootstrap',20_000,authoritativeView);
    const applied = await apply(fresh);
    report.applied = { authority: fresh,native: applied };
    mark('Garbage read back both exact Cordon countdowns from its stock managers');

    const replay = await apply(fresh);
    assert.deepEqual(replay.starts,applied.starts);
    report.replay = replay;
    mark('Repeating the same authority snapshot added no native start');

    observer.close();
    coordinator.poll();
    const unavailable = coordinator.view(followerLevel);
    assert.equal(unavailable.status,'unavailable');
    const withdrawn = await send(unavailable);
    assert.equal(withdrawn.status,'unavailable');
    assert.deepEqual(withdrawn.starts,replay.starts);
    report.unavailable = withdrawn;
    mark('Losing the source withheld new starts without issuing a finish');

    detach();
    connectAuthority(authority.worker);
    const resumed = await wait('Cordon source reattachment',20_000,authoritativeView);
    const restored = await apply(resumed);
    report.reattached = { authority: resumed,native: restored };
    mark('A new observation lease restored the same authority boot and both native schedules');
  } catch (error) {
    failure = error;
    report.failure = error.message;
  } finally {
    try { detach?.(); observer?.close(); } catch (error) { errors.push(error); }
    const stopped = await Promise.allSettled(slots.map(async ({ worker }) => worker?.stop()));
    for (const [i,result] of stopped.entries()) {
      if (result.status === 'rejected') errors.push(result.reason);
      else {
        try { slots[i].native.close(); } catch (error) { errors.push(error); }
      }
    }
    report.ok = !failure && !errors.length;
    if (errors.length) report.cleanupErrors = errors.map((error) => error.message);
    try { writeFileSync(join(root,'emission-follower-live.json'),JSON.stringify(report,null,2)+'\n',{ flag: 'wx' }); }
    catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError([...(failure ? [failure] : []),...errors],'Follower run or cleanup failed');
  if (failure) throw failure;
  return report;
}

if (import.meta.main) {
  const { values,positionals } = parseArgs({
    options: { live: { type: 'boolean' } },allowPositionals: true,
  });
  if (!values.live || positionals.length !== 2) throw Error(usage);
  const [source,destination] = positionals;
  const control = new AbortController();
  const cancel = () => control.abort(Error('Emission follower run interrupted'));
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  try {
    const report = await runEmissionFollowerLive({ live: true,source,destination },{
      signal: control.signal,progress: console.log,
    });
    console.log('Evidence written to '+join(report.root,'emission-follower-live.json'));
  } finally {
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
