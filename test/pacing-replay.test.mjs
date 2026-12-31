import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { measurePacing, parseTiming } from '../harness/pacing-replay.mjs';
import { replayTransforms } from '../harness/pacing-replay-lua.mjs';

const source = readFileSync(new URL('../client/gamedata/scripts/zonem_render.script', import.meta.url), 'utf8');
const row = (x, kind = 's') => ({ id: 1, kind, x, z: 0, px: x, pz: 0 });
const one = (time, x, kind) => ({ time, rows: [row(x, kind)] });

test('pacing parser anonymizes labels, validates clocks and preserves observed and target positions', () => {
  assert.deepEqual(parseTiming('f 0\r\nprivate-one s 1 2 3 4\r\nf 16\r\nprivate-one s 2 3 4 5\r\n'), [
    { time: 0, rows: [{ id: 1, kind: 's', x: 1, z: 2, px: 3, pz: 4 }] },
    { time: 16, rows: [{ id: 1, kind: 's', x: 2, z: 3, px: 4, pz: 5 }] },
  ]);
  assert.throws(() => parseTiming('f 0\na s 1 2 3 4\na s 1 2 3 4\n'), /Duplicate/);
  assert.throws(() => parseTiming('f 1e2\na s 1 2 3 4\n'), /clock/);
  assert.throws(() => parseTiming('f 0\na s 1 2 3 Infinity\n'), /Invalid pacing/);
});

test('pacing measures sustained movement, skips a device frame stall and resets on disappearance', () => {
  const input = parseTiming([
    'f 0', 'a s 0 0 0 0', 'f 100', 'a s 1 0 0 0', 'f 200', 'a s 2 0 0 0',
    'f 400', 'a s 3 0 0 0', 'f 500', 'a s 4 0 1 0', 'f 600', 'f 700', 'a s 5 0 5 0',
  ].join('\n'));
  const scored = measurePacing(input);
  assert.equal(scored.actors, 1);
  assert.equal(scored.segments, 3);
  assert.equal(scored.targetGapP95Ms, 200);
  assert.equal(scored.measuredMs, 200);
  assert.equal(scored.pausedMs, 100);
  assert.equal(scored.excludedFrameMs, 200);
  assert.equal(scored.relativeSpeedVariance, 0.25);
});

test('a sustained walk keeps confirmed motion through a 360 ms gap and settles without overshoot', async () => {
  const inputs = [];
  let x = 0;
  for (let time = 0; time <= 1428; time += 12) {
    if ([204, 408, 612, 972].includes(time)) x = time * 0.002;
    inputs.push(one(time, x));
  }
  const output = await replayTransforms(inputs, source);
  const after = (time) => output.find((frame) => frame.time === time).rows[0].px;
  assert.ok(after(960) > after(948), 'still advancing at the end of the long gap');
  assert.ok(after(960) < 1.224, 'does not extrapolate the last confirmed sample');
  assert.equal(after(1428), 1.944);
  for (const [i, frame] of output.entries()) {
    const point = frame.rows[0];
    assert.ok(point.px >= 0 && point.px <= point.x + 1e-8);
    if (i) assert.ok(point.px >= output[i - 1].rows[0].px - 1e-8);
  }
});

test('a teleport interrupts the reserve immediately and a missing replica or clock reset starts fresh', async () => {
  for (const kind of ['s', 'm']) {
    const inputs = [one(0, 0, kind), one(204, 0.4, kind), one(408, 0.8, kind), one(612, 1.2, kind),
      one(780, 1.2, kind), one(820, 8, kind), one(850, 8, kind),
      { time: 880, rows: [] }, one(900, 9, kind), one(0, -4, kind)];
    const output = await replayTransforms(inputs, source);
    assert.ok(output[4].rows[0].px < 1.2);
    assert.deepEqual(output.slice(5).map(({ rows }) => rows[0]?.px), [8, 8, undefined, 9, -4]);
  }
});
