import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { comparePortalCoverage, endpointStatus, verifyGeometry } from '../harness/portal-coverage.mjs';
import { loadPortalInventory, parsePortalInventory } from '../src/portal-inventory.mjs';

const cordon = 'l01_escape', jupiter = 'jupiter', zaton = 'zaton';
const maps = [cordon, jupiter, zaton];
const bytes = (...parts) => Buffer.concat(parts);
const zero = Buffer.alloc;
const u8 = (value) => Buffer.from([value]);
const u16 = (value) => { const out = zero(2); out.writeUInt16LE(value); return out; };
const u32 = (value) => { const out = zero(4); out.writeUInt32LE(value); return out; };
const f32 = (value) => { const out = zero(4); out.writeFloatLE(value); return out; };
const string = (value) => Buffer.from(`${value}\0`);
const chunk = (id, data) => bytes(u32(id), u32(data.length), data);
const list = (...entries) => bytes(...entries.map((entry, id) => chunk(id, entry)));

function graph() {
  const guid = Buffer.alloc(16, 9);
  const levelGuid = (id) => Buffer.alloc(16, id + 1);
  const headers = maps.map((name, id) => bytes(string(name), zero(12), u8(id), string(''), levelGuid(id)));
  const vertices = maps.map((_, id) => bytes(zero(24), u8(id), zero(17)));
  const tables = maps.map((_, id) => bytes(u32(54), u32(10), u32(1), u32(1), levelGuid(id), guid, u16(id), zero(4)));
  return bytes(u8(10), u16(maps.length), u32(0), u32(0), guid, u8(maps.length), ...headers, ...vertices, ...tables);
}

function spawn(id, name, source, { game, target, enabled = 1, silent = 1 } = {}) {
  const section = game === undefined ? 'space_restrictor' : 'level_changer';
  const common = bytes(u16(source), zero(16), string(''), zero(8), u8(1), u8(0), zero(12), f32(2), u8(3));
  const state = game === undefined ? common : bytes(common, u16(game), u32(0), zero(24),
    string(target ?? maps[game]), string(''), u8(silent), u8(enabled), string(''), u16(26));
  const packet = bytes(u16(1), string(section), string(name), zero(2), zero(34), u16(128), zero(6),
    u16(id), u16(state.length + 2), state);
  return chunk(1, chunk(0, bytes(u16(packet.length), packet)));
}

const settings = '[forward]\nenable = true\npath = forward_drop\n[missing]\nenable = true\npath = missing_drop\n';

function fixture(options) {
  const records = list(spawn(0, 'forward', 0), spawn(1, 'forward_changer', 0, { game: 1 }),
    spawn(2, 'back_native', 1, { game: 0 }), spawn(3, 'other_native', 1, { game: 2, ...options }));
  const waypoint = chunk(1, bytes(string('wp00'), zero(20), u16(0)));
  const path = bytes(chunk(0, string('forward_drop')), chunk(1, chunk(1, chunk(0, waypoint))));
  return bytes(chunk(1, chunk(1, records)), chunk(3, chunk(1, list(path))), chunk(4, graph()));
}

test('reports native-only directions without authorizing them through the production catalogue', () => {
  const { native, catalogue, levels, omittedSections } = parsePortalInventory(fixture(), settings);
  assert.deepEqual(Object.keys(levels), maps);
  assert.deepEqual(omittedSections, ['missing']);
  assert.deepEqual(native.map(({ routes }) => routes), [['forward'], [], []]);
  const back = native[1];
  assert.equal(back.status, 'cross-map');
  assert.equal(back.source.pair, 'exact');
  assert.equal(back.arrival.level, cordon);
  assert.equal(catalogue.destination(back.source, cordon), undefined);
  const coverage = comparePortalCoverage(catalogue.routes, native);
  assert.deepEqual(coverage.scriptedSurface.roundTrip, [cordon]);
  assert.deepEqual(coverage.nativeSurface.roundTrip, [jupiter, cordon]);
  assert.deepEqual(coverage.geometry.nativeSurface.roundTrip, [cordon]);
  const checked = comparePortalCoverage(catalogue.routes, native.map((record) => ({ ...record, geometryStatus: 'passed' })));
  assert.deepEqual(checked.geometry.nativeSurface.roundTrip, [jupiter, cordon]);
  assert.ok(coverage.native.fromCordon.includes(zaton));
  assert.ok(!coverage.native.toCordon.includes(zaton));
});

test('keeps invalid, disabled and malformed native transitions out of reachability', () => {
  for (const [options, expected] of [[{ enabled: 0 }, 'serialized-disabled'], [{ target: cordon }, 'target-map-mismatch'],
    [{ game: 999, target: zaton }, 'target-map-mismatch'], [{ game: 1 }, 'same-map']]) {
    const { native, catalogue } = parsePortalInventory(fixture(options), settings);
    assert.equal(native[2].status, expected);
    assert.ok(!comparePortalCoverage(catalogue.routes, native).native.fromCordon.includes(zaton));
  }
  assert.throws(() => parsePortalInventory(fixture({ silent: 2 }), settings), /invalid transition flags/i);
  const truncated = fixture().subarray(0, -1);
  assert.throws(() => parsePortalInventory(truncated, settings), /truncated/i);
});

test('does not count incomplete geometry checks as passes', () => {
  const clear = { inBounds: true, rejectsOtherLevel: true, acceptedSteps: ['east'] };
  assert.equal(endpointStatus({ source: clear, arrival: clear }, ['source']), 'passed');
  assert.equal(endpointStatus({ source: clear }, ['source']), 'unavailable');
  assert.equal(endpointStatus({ source: { ...clear, inBounds: false } }, ['source']), 'failed');
  assert.equal(endpointStatus({ arrival: { ...clear, acceptedSteps: [] } }, ['source']), 'failed');
});

test('checks pinned portal inputs and refuses mismatched local geometry', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'zonem-portal-inventory-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const ai = zero(56);
  ai.writeUInt32LE(10, 0);
  ai.writeUInt32LE(1, 4);
  const aiPath = join(folder, 'level.ai');
  writeFileSync(aiPath, ai);
  assert.throws(() => loadPortalInventory({ spawnPath: aiPath, sectionsPath: aiPath }), /requires pinned stock/);
  const meshPath = join(folder, 'level.cform');
  writeFileSync(meshPath, 'different collision data');
  const files = { 'level.ai': { sha256: createHash('sha256').update(ai).digest('hex') },
    'level.cform': { sha256: '0'.repeat(64) } };
  await assert.rejects(verifyGeometry(folder, cordon, { nodes: 1, graphGuid: '1'.repeat(32) }, { files }), /graph identity/);
  await assert.rejects(verifyGeometry(folder, cordon, { nodes: 1, graphGuid: '0'.repeat(32) }, { files }), /differs from the geometry batch/);
});
