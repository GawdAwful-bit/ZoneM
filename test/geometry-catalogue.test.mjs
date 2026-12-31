import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findWallWitness, inspectEndpoint, routePasses } from '../harness/geometry-catalogue.mjs';
import { loadGeometry } from '../src/geometry.mjs';

const level = 'l01_escape';
const foreignLevel = 'l02_garbage';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'zonem-catalogue-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const graph = Buffer.alloc(56 + 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  graph.writeFloatLE(1, 8);
  graph.writeFloatLE(1, 12);
  graph.fill(255, 56, 68);
  writeFileSync(join(folder, 'level.ai'), graph);

  return (vertices) => {
    const mesh = Buffer.alloc(36 + vertices.length * 12 + 16);
    mesh.writeUInt32LE(4, 0);
    mesh.writeUInt32LE(vertices.length, 4);
    mesh.writeUInt32LE(1, 8);
    [-4, -2, -4, 4, 3, 4, ...vertices.flat()].forEach((value, index) => mesh.writeFloatLE(value, 12 + index * 4));
    mesh.writeUInt32LE(1, 36 + vertices.length * 12 + 4);
    mesh.writeUInt32LE(2, 36 + vertices.length * 12 + 8);
    writeFileSync(join(folder, 'level.cform'), mesh);
    return { geometry: loadGeometry(folder, level), mesh };
  };
}

test('finds a local wall that blocks both ways and skips a floor', (t) => {
  const setup = fixture(t);
  const { geometry, mesh } = setup([[0, 0, -1], [0, 2, -1], [0, 2, 1]]);
  const witness = findWallWitness(mesh, geometry, level);
  assert.equal(witness.triangle, 0);
  assert.equal(witness.from.level, level);
  assert.equal(Math.hypot(witness.to.x - witness.from.x, witness.to.z - witness.from.z), 0.5);
  assert.equal(findWallWitness(mesh, geometry, foreignLevel), null);
  const floor = setup([[-1, 0, -1], [1, 0, -1], [1, 0, 1]]);
  assert.equal(findWallWitness(floor.mesh, floor.geometry, level), null);
});

test('records which arrival steps clear the wall and rejects mismatched tags', (t) => {
  const { geometry } = fixture(t)([[0, 0, -1], [0, 2, -1], [0, 2, 1]]);
  const pose = { x: -0.125, y: 0, z: -0.5, level };
  const check = inspectEndpoint(geometry, pose, foreignLevel);
  assert.deepEqual(check, { inBounds: true, acceptedSteps: ['west', 'north', 'south'],
    rejectsOtherLevel: true, nearestNodeId: 0, verticalOffset: 0 });
  assert.equal(inspectEndpoint(geometry, pose, level).rejectsOtherLevel, false);
  assert.deepEqual(inspectEndpoint(geometry, { ...pose, x: 50 }, foreignLevel).acceptedSteps, []);
});

test('requires source and destination geometry evidence and a usable arrival step', () => {
  const portal = { resolvesArrival: true, acceptsHandoff: true, rejectsDistantTrigger: true };
  const endpoint = { inBounds: true, rejectsOtherLevel: true, acceptedSteps: [] };
  const arrival = { ...endpoint, acceptedSteps: ['west'] };
  const geometry = { trigger: endpoint, nativeTrigger: endpoint, handoff: endpoint, arrival };
  assert.equal(routePasses({ portal, geometry }), true);
  assert.equal(routePasses({ portal, geometry: { ...geometry, arrival: undefined } }), false);
  assert.equal(routePasses({ portal, geometry: { ...geometry, arrival: endpoint } }), false);
  assert.equal(routePasses({ portal, geometry: { ...geometry, handoff: { ...endpoint, rejectsOtherLevel: false } } }), false);
  assert.equal(routePasses({ portal: { ...portal, rejectsDistantTrigger: false }, geometry }), false);
});
