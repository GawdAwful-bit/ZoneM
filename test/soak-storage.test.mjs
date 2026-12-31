import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchSoakStorage } from '../harness/soak-storage.mjs';

function setup(free = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  let tick;
  const evidence = watchSoakStorage(controller, 'report', {
    system: 'system', temp: 'temp',
    stat(name) {
      if (free[name] === null) throw Error('private path');
      return { bsize: 4096n, bavail: BigInt(free[name] ?? 20) * 262144n };
    },
    interval(fn, ms) {
      assert.equal(ms, 1000);
      tick = fn;
      return setInterval(() => {}, 60000);
    }
  });
  return { controller, signal, tick, evidence, free };
}

test('mixed soak checks free space before starting games', () => {
  for (const [name,value] of [['system',7],['temp',0],['report',1]]) {
    const { tick, signal, evidence } = setup({ [name]: value });
    assert.equal(tick, undefined);
    assert.equal(evidence.stop, name + '-reserve');
    assert.match(signal.reason.message, new RegExp(name));
  }
});

test('pagefile growth during a soak cancels only that playtest, preserving the low water mark', () => {
  const { tick, signal, evidence, free } = setup({system:8});
  assert.equal(signal.aborted, false);
  free.system = 11;
  tick();
  assert.equal(evidence.minimumBytes.system, 8 * 1024**3);
  free.system = 6;
  tick();
  assert.equal(signal.aborted, true);
  assert.equal(evidence.minimumBytes.system, 6 * 1024**3);
  assert.equal(evidence.samples, 2);
  free.system = 0;
  tick();
  assert.equal(evidence.minimumBytes.system, 6 * 1024**3);
});

test('unreadable volumes fail closed without exposing paths and cancellation stops polling', () => {
  const failed = setup({temp:null});
  assert.equal(failed.evidence.stop, 'temp-unavailable');
  assert.doesNotMatch(failed.signal.reason.message, /private/);
  const { controller, tick, evidence } = setup();
  controller.abort();
  tick();
  assert.equal(evidence.samples, 1);
  assert.equal(evidence.stop, undefined);
});
