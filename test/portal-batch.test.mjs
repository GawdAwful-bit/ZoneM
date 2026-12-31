import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectPortalBatchLevels, verifyStoredPortalPair } from '../harness/portal-batch.mjs';
import { mergePortalAudits } from '../harness/portal-batch-audit.mjs';

test('selects maps outside the completed batch or honors an explicit stock subset', () => {
  const graph = { l01_escape: {}, l04u_labx18: {}, fake_start: {} };
  const baseline = { l01_escape: { status: 'passed' }, l04u_labx18: { status: 'failed' } };
  assert.deepEqual(selectPortalBatchLevels(graph, baseline, []), ['l04u_labx18', 'fake_start']);
  assert.deepEqual(selectPortalBatchLevels(graph, baseline, ['l01_escape']), ['l01_escape']);
  assert.throws(() => selectPortalBatchLevels(graph, baseline, ['fake_start', 'fake_start']), /distinct/);
  assert.throws(() => selectPortalBatchLevels(graph, baseline, ['../fake_start']), /game graph/);
});

function pairFixture() {
  const graph = Buffer.alloc(56 + 23);
  const guid = Buffer.alloc(16, 9);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(1, 4);
  guid.copy(graph, 40);
  const mesh = Buffer.alloc(36 + 12 + 16);
  mesh.writeUInt32LE(4, 0);
  mesh.writeUInt32LE(1, 4);
  mesh.writeUInt32LE(1, 8);
  const prefix = Buffer.alloc(16);
  return { graph, mesh, prefix, expected: { nodes: 1, graphGuid: guid.toString('hex') } };
}

test('attests converter output against the pinned map graph and adjacent stored collision data', () => {
  const { graph, mesh, prefix, expected } = pairFixture();
  const archive = Buffer.concat([prefix, graph, mesh]);
  assert.deepEqual(verifyStoredPortalPair(archive, graph, mesh, 'fake_start', expected),
    { graphOffset: prefix.length, meshOffset: prefix.length + graph.length });
  assert.throws(() => verifyStoredPortalPair(archive, graph, mesh, 'fake_start', { ...expected, nodes: 2 }), /all.spawn/);
  const differentGraph = Buffer.from(graph);
  differentGraph[64] = 1;
  assert.throws(() => verifyStoredPortalPair(archive, differentGraph, mesh, 'fake_start', expected), /graph differs/);
  const wrongMesh = Buffer.from(mesh);
  wrongMesh[36] = 1;
  assert.throws(() => verifyStoredPortalPair(archive, graph, wrongMesh, 'fake_start', expected), /mesh differs/);
});

test('refuses ambiguous graph bytes and a nonadjacent mesh for ordinary stock levels', () => {
  const { graph, mesh, prefix, expected } = pairFixture();
  const withDuplicates = Buffer.concat([prefix, graph, mesh, graph]);
  assert.throws(() => verifyStoredPortalPair(withDuplicates, graph, mesh, 'labx8', expected), /duplicate stored graph/i);
  const withGap = Buffer.concat([prefix, graph, prefix, mesh]);
  assert.throws(() => verifyStoredPortalPair(withGap, graph, mesh, 'labx8', expected), /mesh differs/);
});

function splitAudits() {
  const from = 'l01_escape', to = 'labx8';
  const point = { inBounds: true, rejectsOtherLevel: true, acceptedSteps: ['east'] };
  const scripted = { id: 'enter_lab', from, to, lookup: 'passed', geometryStatus: 'unavailable' };
  const native = { objectId: 9, source: { level: from }, target: to, status: 'cross-map', geometryStatus: 'unavailable' };
  const common = { ok: true, version: 1, levels: { [from]: {}, [to]: {} }, omittedSections: [] };
  return [
    { ...common, geometry: { [from]: { status: 'passed' }, [to]: { status: 'unavailable' } },
      scripted: [{ ...scripted, geometry: { trigger: point, handoff: point, nativeTrigger: point } }],
      native: [{ ...native, geometry: { source: point } }] },
    { ...common, geometry: { [from]: { status: 'unavailable' }, [to]: { status: 'passed' } },
      scripted: [{ ...scripted, geometry: { arrival: point } }], native: [{ ...native, geometry: { arrival: point } }] },
  ];
}

test('combines opposite endpoint samples without losing incomplete or conflicting evidence', () => {
  const [first, second] = splitAudits();
  const report = mergePortalAudits(first, second);
  assert.equal(report.complete, true);
  assert.equal(report.ok, true);
  assert.equal(report.native[0].geometryStatus, 'passed');
  assert.equal(report.scripted[0].geometryStatus, 'passed');

  const incomplete = mergePortalAudits(first, first);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.scripted[0].geometryStatus, 'unavailable');

  const conflict = structuredClone(second);
  conflict.native[0].geometry.source = { inBounds: false };
  assert.throws(() => mergePortalAudits(first, conflict), /endpoint differs/);
  conflict.native[0].target = 'l01_escape';
  assert.throws(() => mergePortalAudits(first, conflict), /record differs/);
});
