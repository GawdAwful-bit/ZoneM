import assert from 'node:assert/strict';
import test from 'node:test';
import { createZones } from '../src/zones.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';

function fixture(level) {
  const calls = [];
  const worker = {
    calls,
    ready: true,
    simulation: {
      view(...args) {
        calls.push(['view', ...args]);
        return [level];
      },
      shoot(...args) {
        calls.push(['shoot', ...args]);
        return 'shot';
      },
      loot(...args) {
        calls.push(['loot', ...args]);
        return 'looted';
      },
      collect(...args) {
        calls.push(['collect', ...args]);
        return [{ level }];
      },
      leave(...args) {
        calls.push(['leave', ...args]);
      },
      ready() {
        return worker.ready;
      },
    },
    async stop() {
      calls.push(['stop']);
    },
  };
  return worker;
}

test('parallel ensure calls share a start and reuse the loaded zone', async () => {
  const pending = Promise.withResolvers();
  const worker = fixture(cordon);
  const starts = [];
  const zones = createZones({
    start(level) {
      starts.push(level);
      return pending.promise;
    },
  });
  assert.equal(zones.simulation.ready(), false);
  const first = zones.ensure(cordon);
  assert.equal(zones.ensure(cordon), first);
  await Promise.resolve();
  assert.deepEqual(starts, [cordon]);
  assert.equal(zones.simulation.ready(), false);
  pending.resolve(worker);
  assert.equal(await first, worker.simulation);
  assert.equal(await zones.ensure(cordon), worker.simulation);
  assert.equal(zones.simulation.ready(), true);
  worker.ready = false;
  assert.equal(zones.simulation.ready(), false);
  assert.deepEqual(starts, [cordon]);
  await zones.stop();
});

test('failed starts can be retried and unsupported levels never start', async () => {
  const worker = fixture(garbage);
  let attempts = 0;
  const zones = createZones({
    start(level) {
      assert.equal(level, garbage);
      attempts++;
      if (attempts === 1) throw new Error('first failure');
      if (attempts === 2) return Promise.reject(new Error('second failure'));
      return Promise.resolve(worker);
    },
  });
  await assert.rejects(zones.ensure('l03_agroprom'), /Unsupported zone/);
  await assert.rejects(zones.ensure(garbage), /first failure/);
  await assert.rejects(zones.ensure(garbage), /second failure/);
  assert.equal(zones.simulation.ready(), false);
  assert.equal(await zones.ensure(garbage), worker.simulation);
  assert.equal(attempts, 3);
  await zones.stop();
});

test('routes by level and fans leave out to every running simulation', async () => {
  const a = fixture(cordon),
    b = fixture(garbage);
  const pending = Promise.withResolvers();
  const zones = createZones({ start: (level) => (level === cordon ? a : pending.promise) });
  const router = zones.simulation;
  await zones.ensure(cordon);
  const second = zones.ensure(garbage);
  const p = { id: 'alpha', level: garbage };
  const unknown = { ...p, level: 'l03_agroprom' };
  const action = { id: 'target' },
    geometry = {};
  assert.equal(router.ready(), false);
  assert.deepEqual(router.view(p, 1), []);
  assert.equal(router.shoot(p, action, 2, geometry), undefined);
  assert.deepEqual(router.collect(p.id, garbage), []);
  assert.deepEqual(a.calls, []);
  pending.resolve(b);
  await second;
  assert.equal(router.ready(), true);
  b.ready = false;
  assert.equal(router.ready(), false);
  assert.deepEqual(router.view({ ...p, level: cordon }, 3), [cordon]);
  assert.deepEqual(router.view(p, 4), [garbage]);
  assert.equal(router.shoot(p, action, 5, geometry), 'shot');
  assert.equal(router.loot(p, action, 6, geometry), 'looted');
  assert.deepEqual(router.collect(p.id, garbage), [{ level: garbage }]);
  assert.deepEqual(router.collect(p.id), []);
  assert.deepEqual(router.view(unknown, 7), []);
  assert.equal(router.loot(unknown, action, 8, geometry), undefined);
  router.leave(p.id);
  assert.deepEqual(a.calls, [
    ['view', { ...p, level: cordon }, 3],
    ['leave', 'alpha'],
  ]);
  assert.deepEqual(b.calls, [
    ['view', p, 4],
    ['shoot', p, action, 5, geometry],
    ['loot', p, action, 6, geometry],
    ['collect', 'alpha'],
    ['leave', 'alpha'],
  ]);
  await zones.stop();
});

test('stop waits for in-flight starts and stops every resolved worker once', async () => {
  const a = fixture(cordon),
    b = fixture(garbage);
  const pendingStart = Promise.withResolvers(),
    pendingStop = Promise.withResolvers();
  b.stop = async () => {
    b.calls.push(['stop']);
    await pendingStop.promise;
  };
  const zones = createZones({ start: (level) => (level === cordon ? a : pendingStart.promise) });
  await zones.ensure(cordon);
  const second = zones.ensure(garbage);
  const stopping = zones.stop();
  assert.equal(zones.stop(), stopping);
  await assert.rejects(zones.ensure(cordon), /stopping/);
  assert.equal(zones.simulation.ready(), false);
  assert.deepEqual(zones.simulation.view({ level: cordon }, 1), []);
  assert.deepEqual(a.calls, []);
  pendingStart.resolve(b);
  assert.equal(await second, b.simulation);
  let stopped = false;
  stopping.then(() => {
    stopped = true;
  });
  await new Promise(setImmediate);
  assert.deepEqual(a.calls, [['stop']]);
  assert.deepEqual(b.calls, [['stop']]);
  assert.equal(stopped, false);
  pendingStop.resolve();
  await stopping;
  await zones.stop();
  assert.deepEqual(a.calls, [['stop']]);
  assert.deepEqual(b.calls, [['stop']]);
});

test('shutdown continues across worker stop failures and ignores rejected starts', async () => {
  const a = fixture(cordon),
    b = fixture(garbage);
  const error = new Error('stop failed');
  a.stop = () => {
    a.calls.push(['stop']);
    throw error;
  };
  const zones = createZones({ start: (level) => (level === cordon ? a : b) });
  await Promise.all([zones.ensure(cordon), zones.ensure(garbage)]);
  await assert.rejects(zones.stop(), (failure) => {
    assert.deepEqual(failure.errors, [error]);
    return true;
  });
  assert.deepEqual(a.calls, [['stop']]);
  assert.deepEqual(b.calls, [['stop']]);

  const pending = Promise.withResolvers();
  const waiting = createZones({ start: () => pending.promise });
  const failedStart = assert.rejects(waiting.ensure(cordon), /start failed/);
  const stopping = waiting.stop();
  pending.reject(new Error('start failed'));
  await Promise.all([failedStart, stopping]);
});

test('enabled expansions share exactly one worker per level and shut down together', async () => {
  const enabled = [cordon, garbage, 'k01_darkscape', 'l03_agroprom'];
  const hosts = [];
  const manager = createZones({enabled, start(level) {
    const host = fixture(level);
    hosts.push(host);
    return host;
  }});
  assert.deepEqual(manager.levels, enabled);
  await Promise.all([...enabled,...enabled].map(manager.ensure));
  assert.equal(hosts.length,4);
  for(const level of enabled) assert.deepEqual(manager.simulation.view({level},0),[level]);
  await manager.stop();
  for(const host of hosts) assert.deepEqual(host.calls.at(-1),['stop']);
  assert.throws(()=>createZones({enabled:['unknown'],start:fixture}),/Unsupported zone/);
});

test('cold loads serialize at capacity and only an unoccupied non-Cordon map can retire',async()=>{
  const hosts=new Map(), order=[];
  const zones=createZones({enabled:[cordon,garbage,'k00_marsh','l05_bar'],maxResident:3,
    async start(level){order.push(level);const host=fixture(level);hosts.set(level,host);return host;}});
  const leave=zones.retain(garbage);
  const leaveMarsh=zones.retain('k00_marsh');
  await Promise.all([cordon,garbage,'k00_marsh'].map(zones.ensure));
  assert.deepEqual(order,[cordon,garbage,'k00_marsh']);
  await assert.rejects(zones.ensure('l05_bar'),/occupied/);
  leaveMarsh();
  leaveMarsh();
  await zones.ensure('l05_bar');
  assert.deepEqual(hosts.get('k00_marsh').calls,[['stop']]);
  assert.deepEqual(zones.simulation.view({level:'k00_marsh'},0),[]);
  assert.deepEqual(zones.simulation.view({level:garbage},0),[garbage]);
  leave();
  await zones.ensure('k00_marsh');
  assert.equal(order.filter(n=>n==='k00_marsh').length,2);
  assert.deepEqual(hosts.get(garbage).calls.at(-1),['stop']);
  await zones.stop();
});

test('failed save leaves the old zone quarantined and cannot oversubscribe memory',async()=>{
  const zones=createZones({enabled:[cordon,garbage,'k00_marsh'],maxResident:2,start(level){
    const host=fixture(level);
    if(level===garbage)host.stop=async()=>{throw Error('save refused')};
    return host;
  }});
  await zones.ensure(cordon);
  await zones.ensure(garbage);
  await assert.rejects(zones.ensure('k00_marsh'),/save refused/);
  await assert.rejects(zones.ensure(garbage),/retiring/);
  await assert.rejects(zones.ensure('k00_marsh'),/occupied/);
  await zones.stop();
});
