import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClearance } from '../src/clearance.mjs';
import { createPortalPlacement } from '../src/movement-placement.mjs';
import { move } from '../src/world.mjs';
import { replayStockPlacements } from '../harness/movement-placement.mjs';

const level = 'l02_garbage';
const authored = { level, x: 0, y: -0.06, z: 0, yaw: 0.31, levelVertexId: 10, gameVertexId: 81 };
const floor = (left = -3, right = 3, lo = 0, hi = lo) =>
  [[left, lo, -3], [right, hi, -3], [right, hi, 3], [left, lo, 3]];
const wall = [[0, -1, -2], [0, 2, -2], [0, 2, 2], [0, -1, 2]];

function meshOf(...surfaces) {
  const vertexCount = surfaces.length * 4;
  const start = 36 + vertexCount * 12;
  const mesh = Buffer.alloc(start + surfaces.length * 32);
  [4, vertexCount, surfaces.length * 2].forEach((number, index) => mesh.writeUInt32LE(number, index * 4));
  [-8, -3, -8, 8, 5, 8].forEach((number, index) => mesh.writeFloatLE(number, 12 + index * 4));
  for (const [i, quad] of surfaces.entries()) {
    quad.flat().forEach((number, j) => mesh.writeFloatLE(number, 36 + i * 48 + j * 4));
    [0, 1, 2, 0, 2, 3].forEach((corner, j) => mesh.writeUInt32LE(4 * i + corner,
      start + 32 * i + (j >= 3 ? 16 : 0) + 4 * (j % 3)));
  }
  return mesh;
}

function setup(...surfaces) {
  const mesh = meshOf(...surfaces);
  const { sweep } = createClearance(mesh, level);
  return { mesh, sweep, place: createPortalPlacement(mesh, level, sweep) };
}

test('trusted embedded arrival settles onto its support before the normal movement decision', () => {
  const { sweep, place } = setup(floor());
  const result = place(authored);
  assert.equal(result.kind, 'settled');
  assert.equal(result.lift, 0.06);
  assert.deepEqual(result.pose, { ...authored, y: 0 });
  assert.equal(authored.y, -0.06);
  assert.equal(place(result.pose).kind, 'clear');
  assert.equal(place(result.pose).pose, result.pose);

  const geometry = { allows: () => true, allowsPlayerMove: (from, to, options) => sweep(from, to, options).clear };
  const report = { seq: 1, x: 0.25, y: 0, z: 0 };
  const oldState = { pose: authored, ack: 0, movedAt: 0, credit: 2 };
  const settledState = { ...oldState, pose: result.pose };
  assert.equal(move(oldState, report, 100, geometry), 'OBSTRUCTED');
  assert.equal(oldState.ack, 0);
  assert.equal(move(settledState, report, 100, geometry), undefined);
  assert.equal(settledState.ack, 1);
  assert.equal(settledState.pose.x, 0.25);
});

test('settlement follows the actual sloping triangle rather than a rounded or fixed lift', () => {
  const { place } = setup(floor(-3, 3, -0.75, 0.75));
  const arrival = { ...authored, x: 1, y: 0.19 };
  const result = place(arrival);
  assert.equal(result.kind, 'settled');
  assert.deepEqual(result.pose, { ...arrival, y: 0.25 });
});

test('wall, steep face, floor edge, deep overlap and low ceiling do not produce a correction', () => {
  for (const [surfaces, pose] of [
    [[wall], { ...authored, x: 0.1 }],
    [[floor(-1, 1, -2, 2)], authored],
    [[floor(-3, 0)], { ...authored, x: 0.1 }],
    [[floor()], { ...authored, y: -0.076 }],
    [[floor(), floor(-3, 3, 1.76)], authored],
  ]) {
    const outcome = setup(...surfaces).place(pose);
    assert.equal(outcome.kind, 'obstructed');
    assert.equal(outcome.pose, pose);
  }
  const ceiling = setup(floor(), floor(-3, 3, 1.76)).place(authored);
  assert.equal(ceiling.remaining?.kind, 'blocked');
});

test('clear, unverified and mismatched diagnostic inputs cannot move the authored pose', () => {
  const { mesh, place } = setup(floor());
  const clear = { ...authored, y: 0.2 };
  assert.deepEqual(place(clear), { kind: 'clear', pose: clear });
  for (const pose of [{ ...authored, level: 'l01_escape' }, { ...authored, levelVertexId: undefined },
    { ...authored, gameVertexId: 65535 }, { ...authored, z: Infinity }]) {
    assert.deepEqual(place(pose), { kind: 'unverified', pose });
  }
  let calls = 0;
  const mismatch = createPortalPlacement(mesh, level, () => {
    calls++;
    return { clear: false, kind: 'blocked', material: 3, triangle: 0 };
  });
  assert.equal(mismatch(authored).kind, 'obstructed');
  assert.equal(calls, 1);
});

test('pinned Cordon-linked stock arrivals regain their permitted capsule departures', {
  skip: !process.env.ZONEM_MOVEMENT_GEOMETRY || !process.env.ZONEM_PORTAL_FIXTURE,
}, () => {
  const { affected, counts } = replayStockPlacements({ geometryRoot: process.env.ZONEM_MOVEMENT_GEOMETRY,
    portalDir: process.env.ZONEM_PORTAL_FIXTURE, targets: ['l02_garbage', 'l04_darkvalley', 'l05_bar'] });
  assert.equal(counts.settled, 3);
  assert.equal(counts.obstructed + counts.unverified, 0);
  const departures = new Map([['l02_garbage', 3], ['l04_darkvalley', 2], ['l05_bar', 4]]);
  for (const { level: map, before, after, kind, liftM } of affected) {
    assert.equal(kind, 'settled');
    assert.ok(liftM >= 0.054 && liftM < 0.075);
    assert.ok(before.every(({ code, ack }) => code === 'OBSTRUCTED' && ack === 0));
    assert.equal(after.filter(({ code, ack }) => code === null && ack === 1).length, departures.get(map));
  }
});
