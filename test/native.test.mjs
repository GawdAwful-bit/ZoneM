import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNative } from '../src/native.mjs';

const alpha = { id: 'alpha', level: 'l01_escape', x: 0, y: 0, z: 0 };
const bravo = { ...alpha, id: 'bravo', x: 5 };
const npc = { id: 'cordon_stalker-13', x: 10, y: 0, z: 0, yaw: 0, hp: 1 };

test('only the sticky authority updates an observed native NPC', () => {
  const native = createNative();
  assert.equal(native.observe(alpha, [npc], 0), true);
  assert.deepEqual(native.view(bravo, 0), []);
  assert.equal(native.observe(bravo, [{ ...npc, x: 12, hp: 0 }], 200), true);
  assert.deepEqual(native.view(alpha, 200), [{ ...npc, authority: true }]);
  assert.deepEqual(native.view(bravo, 200), [{ ...npc, authority: false }]);

  const moved = { ...npc, x: 11, yaw: -1, hp: 0.8 };
  assert.equal(native.observe(alpha, [moved], 300), true);
  assert.deepEqual(native.view(bravo, 300), [{ ...moved, authority: false }]);
  assert.equal(native.observe(alpha, [{ ...moved, hp: 1 }], 400), true);
  assert.deepEqual(native.view(alpha, 400), [{ ...moved, authority: true }]);
  assert.deepEqual(native.view({ ...bravo, x: 132 }, 400), []);
  assert.deepEqual(createNative().view(alpha, 400), []);
});

test('a stale authority hands over after five seconds with its last accepted state', () => {
  const native = createNative();
  native.observe(alpha, [npc], 0);
  native.observe(bravo, [{ ...npc, x: 14 }], 4900);
  assert.equal(native.view(bravo, 5000)[0].authority, false);

  native.observe(bravo, [{ ...npc, x: 15 }], 5001);
  assert.deepEqual(native.view(bravo, 5001), [{ ...npc, authority: true }]);
  assert.equal(native.view(alpha, 5001)[0].authority, false);
  native.observe(bravo, [{ ...npc, x: 11 }], 5100);
  assert.equal(native.view(alpha, 5100)[0].x, 11);

  native.leave('bravo');
  assert.equal(native.view(alpha, 5101)[0].authority, false);
  native.observe(alpha, [{ ...npc, x: 18 }], 5102);
  assert.deepEqual(native.view(alpha, 5102), [{ ...npc, x: 11, authority: true }]);
});

test('disconnect hands over to a live observer and preserves damage across reconnect', () => {
  const native = createNative();
  native.observe(alpha, [npc], 100);
  native.observe(bravo, [npc], 200);
  assert.equal(native.hit(bravo, npc.id, 0.45, 200), true);
  assert.equal(native.hit(bravo, npc.id, 0.5, 200), false);
  assert.equal(native.hit(bravo, 'untracked', 0.2, 200), false);
  assert.equal(native.hit({ ...bravo, x: 131 }, npc.id, 0.2, 200), false);
  assert.equal(native.hit({ ...bravo, level: 'l02_garbage' }, npc.id, 0.2, 200), false);
  assert.equal(native.hit(bravo, npc.id, -0.1, 200), false);

  native.leave(alpha.id);
  assert.deepEqual(native.view(bravo, 201), [{ ...npc, hp: 0.45, authority: true }]);
  assert.deepEqual(native.view(alpha, 201), []);
  native.observe(bravo, [{ ...npc, x: 13, hp: 1 }], 202);
  assert.deepEqual(native.view(bravo, 202), [{ ...npc, x: 13, hp: 0.45, authority: true }]);
  native.leave(bravo.id);

  native.observe(alpha, [npc], 10000);
  assert.deepEqual(native.view(alpha, 10000), [{ ...npc, x: 13, hp: 0.45, authority: true }]);
});

test('invalid observations are rejected as a whole and view follows the latest valid batch', () => {
  const native = createNative();
  assert.equal(native.observe(alpha, [{ ...npc, x: 120 }], 1), true);
  const before = native.view(alpha, 1);
  const invalidRows = [
    [{ ...npc, id: 'bad id' }],
    [{ ...npc, x: 120.0001 }],
    [{ ...npc, x: NaN }],
    [{ ...npc, hp: 1.01 }],
    [{ ...npc, yaw: Math.PI + 0.01 }],
    Array.from({ length: 13 }, (_, index) => ({ ...npc, id: `npc_${index}` })),
    [npc, npc],
  ];
  for (const rows of invalidRows) {
    assert.equal(native.observe(alpha, rows, 2), false);
    assert.deepEqual(native.view(alpha, 2), before);
  }
  assert.equal(native.observe({ ...alpha, level: 'l02_garbage' }, [npc], 2), false);
  assert.equal(native.observe(alpha, [npc], 0), false);
  assert.equal(native.observe(alpha, [], 2), true);
  assert.deepEqual(native.view(alpha, 2), []);
});
