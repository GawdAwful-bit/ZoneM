import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runEmissionLive } from '../harness/emission-live.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const last = '2024 2 29 13 0 0 0';
const empty = '0 0 0 0 0 0 0';

function setup(t) {
  mkdirSync(resolve('.local'),{ recursive: true });
  const work = mkdtempSync(join(resolve('.local'),'emission-live-test-'));
  t.after(() => rmSync(work,{ recursive: true,force: true,maxRetries: 3 }));
  const source = join(work,'source');
  const destination = join(work,'run');
  mkdirSync(source);
  return { live: true,source,destination };
}

function nativeFixtures({ failLevel } = {}) {
  const workers = [];
  const history = [];
  let tick=0;
  function pump(w) {
    if (w.child.exitCode !== null) return;
    w.sequence++;
    writeFileSync(join(w.dir,'population-out.txt'),w.sequence+'\nEND\n');
    const flag = join(w.dir,'emission-observe.flag');
    if (!existsSync(flag)) return;
    const [,epoch,lease,level] = readFileSync(flag,'utf8').trimEnd().split(' ');
    const time = '2024 2 29 14 '+Math.floor(w.sequence/60)+' '+w.sequence%60+' 123';
    const emission = w.level === cordon
      ? 'EMISSION 1 '+last+' 8100 '+last
      : 'EMISSION 0 '+empty+' 9100 '+last;
    const status = w.saved ? 'ready' : 'unavailable';
    const body = w.saved ? ['CLOCK '+time,emission,'PSI 0 '+empty+' 16200 '+last] : [];
    const header = ['EMISSIONS1',epoch,lease,level,w.sequence,status].join(' ');
    writeFileSync(join(w.dir,'emission-observation.txt'),[header,...body,'END',''].join('\n'));
  }
  return {
    deps: {
      provision(source,root) {
        assert(existsSync(source));
        mkdirSync(root);
        writeFileSync(join(root,'.zonem-host'),'fixture');
        history.push(['provision',root]);
        return root;
      },
      async start(root,{ level,persist }) {
        history.push(['start',level]);
        if (level === failLevel) throw Error('fixture failed to start');
        assert.equal(persist,true);
        assert(existsSync(join(root,'gamedata','scripts','zonem_emission_observer.script')));
        const dir = join(root,'appdata','zonem');
        mkdirSync(dir,{ recursive: true });
        const serial = workers.length+1;
        const child = { exitCode: null,pid: 200+serial };
        writeFileSync(join(dir,'worker-epoch.txt'),String(serial).repeat(29)+'\n');
        writeFileSync(join(dir,'worker-level.txt'),level+'\n');
        const w = {
          dir,child,level,sequence: 0,saved: false,
          async snapshot() {
            assert(w.sequence>=2);
            history.push(['snapshot',level]);
            w.saved=true;
            return { stem: 'native_'+level };
          },
          async stop() {
            history.push(['stop',level]);
            child.exitCode=0;
          },
        };
        workers.push(w);
        pump(w);
        return w;
      },
      now: () => tick,
      async pause(delay) {
        tick += delay;
        for (const w of workers) pump(w);
      },
    },
    history,
    workers,
  };
}

test('late Garbage stock feed never becomes authority and expiry and detach invalidate both views',async (t) => {
  const run = setup(t);
  const { deps,history,workers } = nativeFixtures();
  const result = await runEmissionLive(run,deps);
  assert(result.ok);
  assert.equal(result.checks.length,5);
  assert.deepEqual(history.filter(([event]) => event !== 'provision'),[
    ['start',cordon],['snapshot',cordon],['start',garbage],['snapshot',garbage],['stop',cordon],['stop',garbage],
  ]);
  assert.notEqual(result.workers[cordon].initial.epoch,result.workers[garbage].initial.epoch);
  assert.equal(result.workers[garbage].advanced.emission.active,false);
  assert.equal(result.lateMap.authority.source.level,cordon);
  assert.equal(result.lateMap.authority.emission.active,true);
  assert(result.stale.sourceSequence > result.stale.replayed.sequence);
  assert.equal(result.stale.view.status,'unavailable');
  assert.equal(result.disconnect.restored.status,'ready');
  assert.equal(result.disconnect.disconnected.status,'unavailable');
  assert.equal(result.disconnect.workersStillRunning,true);
  assert.notEqual(result.lateObserver.retiredLease,result.lateObserver.lease);
  assert.equal(result.lateObserver.view.source.epoch,result.workers[cordon].initial.epoch);
  assert.equal(result.sourceExit.observer,'detached');
  assert.equal(result.sourceExit.view.status,'unavailable');
  assert.equal(result.sourceExit.garbage.epoch,result.workers[garbage].initial.epoch);
  assert(result.sourceExit.garbage.sequence > result.sourceExit.peerSequenceAtExit);
  assert.deepEqual(JSON.parse(readFileSync(join(run.destination,'emission-live.json'),'utf8')),result);
  assert(workers.every(({ dir }) => !existsSync(join(dir,'emission-observe.flag'))));
  for (const level of [cordon,garbage])
    assert(!existsSync(join(run.destination,level,'gamedata','scripts','zonem_emission_observer.script')));
});

test('requires explicit live opt-in and a new root, and cleans partial startup after a peer failure',async (t) => {
  const run = setup(t);
  const { deps,history } = nativeFixtures({ failLevel: garbage });
  await assert.rejects(runEmissionLive({ ...run,live: false },deps),/Usage/);
  await assert.rejects(runEmissionLive({ ...run,destination: run.source },deps),/new private/);
  assert.equal(history.length,0);
  await assert.rejects(runEmissionLive(run,deps),/fixture failed to start/);
  assert(history.some(([op,level]) => op === 'stop' && level === cordon));
  for (const level of [cordon,garbage])
    assert(!existsSync(join(run.destination,level,'gamedata','scripts','zonem_emission_observer.script')));
  const evidence = JSON.parse(readFileSync(join(run.destination,'emission-live.json'),'utf8'));
  assert.equal(evidence.ok,false);
  assert.equal(evidence.failure,'fixture failed to start');
  await assert.rejects(runEmissionLive(run,deps),/new private/);
});
