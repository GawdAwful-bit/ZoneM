import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intersectsBox, panelCollision } from './security-mesh.mjs';
import { scanHouse } from './security.mjs';

test('segment tests honor repair yaw, fixed door pivot, bank, and collision flags', () => {
  assert(intersectsBox([-2, 0, 0], [2, 0, 0], [1, 1, 1]));
  assert(!intersectsBox([-2, 2, 0], [2, 2, 0], [1, 1, 1]));
  assert(!intersectsBox([-3, 0, 0], [-2, 0, 0], [1, 1, 1]));

  const axes = [[1,0,0],[0,1,0],[0,0,1]];
  const door = { half: [.65,1.225,.03], frames: [{ origin: [-.65,1.225,0], axes }], flags: 0 };
  const board = { half: [.75,.05,2.45], frames: [{ origin: [0,0,0], axes }], flags: 1 };
  const block = panelCollision([['door',0,0,0,90,0], ['cladding',3,1,0,0,-90]],
    new Map([['door',[door]], ['cladding',[board]]]));
  assert(block([-1,1,-.65], [1,1,-.65], 'ray'));
  assert(!block([-1,1,.65], [1,1,.65], 'ray'));
  assert(block([2,1.55,0], [4,1.55,0], 'body'));
  assert(!block([2,1.55,0], [4,1.55,0], 'ray'));
  assert(!block([2,1.85,0], [4,1.85,0], 'body'));
});

test('finds open approach rays and roof drops, and respects stock and repair collision', () => {
  const h = { map: 'map', low: [-1,0,-1], high: [1,3,1], entry: [0,0,0], locker: [0,0,0] };
  const nav = { ground: ([x,,z]) => [x,0,z] };
  const stock = [
    { map: 'map', section: 'climable_object', name: 'clmbl#1', pos: [1.5,2,0] },
    { map: 'other', section: 'climable_object', name: 'clmbl#2', pos: [1.5,2,0] },
  ];
  const open = scanHouse(h, nav, { blocked: () => false, slice: () => [] }, () => false, stock);
  assert.equal(open.wallLines.length, 4);
  assert.equal(open.seams.length, 4);
  assert.equal(open.bodyLines.length, 4);
  assert(open.roofLines.length > 0 && open.roofReaches.length > 0);
  assert.deepEqual(open.ladders.map(l => l.name), ['clmbl#1']);

  const enclosed = scanHouse(h, nav, { blocked: () => true, slice: () => [] }, () => true, stock);
  for (const key of ['wallLines','seams','bodyLines','roofLines','roofReaches']) assert.equal(enclosed[key].length, 0);
  assert.equal(enclosed.ladders.length, 1);
});
