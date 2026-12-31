import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditCatalogue, chooseStarts, classifyLevels } from '../harness/catalogue.mjs';

const base = 'l01_escape';
const a = 'l02_garbage';
const b = 'l03_agroprom';
const c = 'l04_darkvalley';
const cave = 'l03u_agr_underground';
const isolated = 'jupiter';
const maps = [base, a, b, c, cave, isolated, 'fake_start'];

function edge(from, to, usable = true, suffix = '') {
  return { id: `${from}-${to}${suffix}`, from, to, usable,
    arrival: { level: to, x: 1, y: 2, z: 3, levelVertexId: 4, gameVertexId: 5, yaw: 1 },
    geometry: { arrival: { nearestNodeId: 4 } } };
}

test('classifies directed surface reachability from Cordon without assuming reverse edges', () => {
  const graph = [edge(base, a), edge(a, b), edge(b, base), edge(b, c), edge(c, base, false), edge(c, cave),
    edge(cave, base), edge(isolated, a)];
  const levels = classifyLevels(maps, graph);
  assert.deepEqual(Object.keys(levels).filter((map) => levels[map].twoWay), [base, a, b]);
  assert.equal(levels[c].reachableFromOrigin, true);
  assert.equal(levels[c].canReturnToOrigin, false);
  assert.deepEqual(levels[c].blockedOut, [graph[4].id]);
  assert.equal(levels[isolated].reachableFromOrigin, false);
  assert.equal(levels[isolated].canReturnToOrigin, true);
  assert.equal(levels[cave].kind, 'underground');
  assert.equal(levels[cave].reachableIncludingUnderground, true);
  assert.equal(levels[cave].returnIncludingUnderground, true);
  assert.equal(levels.fake_start.kind, 'auxiliary');
  assert.deepEqual(levels[base].in, [graph[2].id, graph[6].id]);
});

test('does not generate level data when the origin has no return path from another surface map', () => {
  const graph = [edge(base, a), edge(a, base, false)];
  const levels = classifyLevels([base, a], graph);
  assert.deepEqual(chooseStarts(levels, graph, []), {});
});

test('selects stock starts with geometry, emits explicit overlay labels, and preserves arrival vertices', () => {
  const graph = [edge(base, a), edge(a, b), edge(b, base), edge(base, b, false), edge(c, b)];
  const levels = classifyLevels(maps, graph);
  const pose = { level: base, x: 20, y: 21, z: 22, levelVertexId: 23, gameVertexId: 24, yaw: 0 };
  const starts = [
    { label: 'another', pose, geometry: { steps: 4, nearestNodeId: 23 } },
    { label: 'rookie_village', pose, geometry: { steps: 4, nearestNodeId: 23 } },
    { label: 'train_hangar', pose: { ...pose, level: a }, geometry: { steps: 0, nearestNodeId: 23 } },
  ];
  const data = chooseStarts(levels, graph, starts);
  assert.deepEqual(Object.keys(data), [base, a, b]);
  assert.deepEqual(data[base].nativeStart, { label: 'rookie_village', source: 'stock-location-section', ...pose });
  assert.deepEqual(data[b].travelFallback, { route: graph[1].id, ...graph[1].arrival });
  assert.deepEqual(data[a].nativeStart, { label: 'zonem_start_l02_garbage', source: 'overlay-from-stock-arrival',
    route: graph[0].id, ...graph[0].arrival, yaw: 0 });
});

test('prefers a verified known default discovery route for a fallback', () => {
  const graph = [edge(base, a), edge(base, a, true, '-default'), edge(a, base)];
  graph[1].gate = { declaredDefaultGroups: ['general'] };
  const data = chooseStarts(classifyLevels([base, a], graph), graph, []);
  assert.equal(data[a].travelFallback.route, graph[1].id);
});

test('audit fails closed when local stock portal inputs are missing', async () => {
  const root = new URL('./fixtures/no-such-stock-catalogue/', import.meta.url);
  await assert.rejects(auditCatalogue({ portalDir: fileURLToPath(root) }), { code: 'ENOENT' });
});
