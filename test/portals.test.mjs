import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadLevelCrossTable, loadPortals, parsePortals } from '../src/portals.mjs';

const joinBytes = (...parts) => Buffer.concat(parts);
const byte = (value) => Buffer.from([value]);
function word(value) {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
}
function dword(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}
function float(value) {
  const out = Buffer.alloc(4);
  out.writeFloatLE(value);
  return out;
}
const zeros = (count) => Buffer.alloc(count);
const vec = (x = 0, y = 0, z = 0) => joinBytes(float(x), float(y), float(z));
const str = (value) => Buffer.from(value + '\0');
const tag = (id, body) => joinBytes(dword(id), dword(body.length), body);
const list = (...items) => joinBytes(...items.map((item, id) => tag(id, item)));
const world = ['map_a', 'map_b', 'map_c'];
const at = (level, x, y = 0, z = 0) => ({ level, x, y, z });

function fixtureGraph() {
  const guid = Buffer.alloc(16, 9);
  const levelGuid = (i) => Buffer.alloc(16, i + 1);
  const maps = world.map((level, i) => joinBytes(str(level), vec(), byte(i + 1), str(level), levelGuid(i)));
  const vertices = world.map((_, i) => {
    const vertex = zeros(42);
    vertex[24] = i + 1;
    return vertex;
  });
  const cross = world.map((_, i) => {
    const cells = joinBytes(...Array.from({ length: 5 }, () => joinBytes(word(i), float(0))));
    const table = joinBytes(dword(10), dword(5), dword(1), levelGuid(i), guid, cells);
    return joinBytes(dword(table.length + 4), table);
  });
  return joinBytes(byte(10), word(world.length), dword(0), dword(0), guid, byte(world.length),
    ...maps, ...vertices, ...cross);
}

function spawnRecord(index, { section, name, source = 0, vertex = 1, x = 0, radius = 2, rotation = vec(),
  shapes = [joinBytes(byte(0), vec(), float(radius))], destination, reject, enabled = true }) {
  const state = joinBytes(
    word(source), zeros(8), dword(vertex), zeros(4), str(reject ? `[pt_move_if_reject]\npath = ${reject}` : ''),
    zeros(8), byte(shapes.length), ...shapes, byte(3),
    ...(destination ? [word(destination.game), dword(destination.vertex), vec(destination.x), vec(0, 1.5),
      str(destination.level), str('arrival_graph_point'), byte(1), byte(Number(enabled)),
      str('invitation'), word(26)] : []),
  );
  const packet = joinBytes(word(1), str(section), str(name), byte(0), byte(254), vec(x), rotation, zeros(10),
    word(128), zeros(4), word(0), word(index), word(state.length + 2), state);
  return tag(1, tag(0, joinBytes(word(packet.length), packet)));
}

const prompt = (name, source, x) => ({ section: 'space_restrictor', name, source, x });
const changer = (name, source, x, game, vertex, targetX, reject, extra = {}) => ({
  section: 'level_changer', name, source, x, reject,
  destination: { game, vertex, x: targetX, level: world[game] }, ...extra,
});
const waypoint = (name, source, x, vertex = 2) => ({ name, source, x, vertex });

function fixture({
  spawns = [prompt('forward', 0, 0), changer('forward_changer', 0, 20, 1, 3, 70, 'forward_reject'),
    prompt('reverse', 1, 65), changer('reverse_changer', 1, 62, 0, 4, -3, 'reverse_reject')],
  paths = [waypoint('forward_drop', 0, 20), waypoint('reverse_drop', 1, 62)],
} = {}) {
  const ways = paths.map(({ name, source, x, vertex }) => {
    const point = joinBytes(str('wp00'), vec(x), dword(0), dword(vertex), word(source));
    return joinBytes(tag(0, str(name)), tag(1, tag(1, tag(0, tag(1, point)))));
  });
  return joinBytes(tag(1, tag(1, list(...spawns.map((s, i) => spawnRecord(i, s))))),
    tag(3, tag(1, list(...ways))), tag(4, fixtureGraph()));
}

const config = `[forward]
enable = true ; stock comments are ignored
path = forward_drop
reject_path = forward_reject

[reverse]
enable = true
path = reverse_drop
reject_path = reverse_reject
`;
const options = { levels: world.slice(0, 2) };

test('reads directed stock records, preserves vertex IDs and returns only trusted arrivals', () => {
  const portals = parsePortals(fixture(), config, options);
  assert.deepEqual(portals.levels, ['map_a', 'map_b']);
  assert.equal(portals.routes.length, 2);
  const [forward, reverse] = portals.routes;
  assert.equal(forward.changer, 'forward_changer');
  assert.equal(forward.trigger.x, 0);
  assert.equal(forward.handoff.x, 20);
  assert.equal(forward.handoff.levelVertexId, 2);
  assert.equal(forward.nativeTrigger.levelVertexId, 1);
  const source = { ...at('map_a', 1), arrival: { x: 987 }, token: 'untrusted' };
  assert.deepEqual(portals.destination(source, 'map_b'), {
    level: 'map_b', x: 70, y: 0, z: 0, yaw: 1.5, levelVertexId: 3, gameVertexId: 1,
  });
  assert.equal(portals.destination(at('map_b', 66), 'map_a').x, -3);
  assert.equal(reverse.arrival.levelVertexId, 4);
  portals.destination(source, 'map_b').x = 999;
  assert.equal(portals.destination(source, 'map_b').x, 70);
  assert.ok(Object.isFrozen(portals.routes) && Object.isFrozen(forward.arrival));
});

test('server validation rejects far, non-finite, wrong-map and forged placement inputs', () => {
  const portals = parsePortals(fixture(), config, options);
  assert.equal(portals.destination(at('map_a', 100), 'map_b'), undefined);
  assert.equal(portals.destination(at('map_a', NaN), 'map_b'), undefined);
  assert.equal(portals.destination(at('map_c', 0), 'map_b'), undefined);
  assert.equal(portals.destination(at('map_a', 0), 'map_c'), undefined);
  assert.equal(portals.destination(at('map_a', 0), 'map_a'), undefined);
  assert.equal(portals.destination(at('map_a', 0), { level: 'map_b' }), undefined);
  assert.equal(portals.enteringChanger(at('map_a', 0), { x: 20.1, y: 0, z: 0 }), true);
  assert.equal(portals.enteringChanger(at('map_a', 0), at('map_b', 20)), false);
  assert.equal(portals.enteringChanger(at('map_a', 0), at('map_a', 24)), false);
  assert.equal(portals.enteringChanger(at('map_a', 0), at('map_a', 70)), false);
  assert.equal(portals.enteringChanger(at('map_a', 100), at('map_a', 20)), false);
  assert.equal(portals.enteringChanger(at('map_a', 0), { x: 20, y: Infinity, z: 0 }), false);
});

test('stock source admission respects rotated and displaced shapes and the native changer volume', () => {
  const box = joinBytes(byte(1), vec(12), vec(0, 2), vec(0, 0, 2), vec(3));
  const sphere = joinBytes(byte(0), vec(0, 0, 7), float(1));
  const portals = parsePortals(fixture({
    spawns: [
      { ...prompt('forward', 0, 0), rotation: vec(0, Math.PI / 2), shapes: [box, sphere] },
      changer('forward_changer', 0, 20, 1, 3, 70, 'forward_reject'),
    ],
    paths: [waypoint('forward_drop', 0, 20)],
  }), config, options);
  const handoff = at('map_a', 20);
  // Departure from the rotated box, displaced sphere or native changer.
  for (const close of [at('map_a', 0, 0, 9.5), at('map_a', -7), handoff]) {
    assert.equal(portals.destination(close, 'map_b')?.x, 70);
    assert.equal(portals.enteringChanger(close, handoff), true);
  }
  // Points near the origins or waypoint can still miss every stock shape.
  for (const outside of [at('map_a', 9.5), at('map_a', 0, 4, 5), at('map_a', 14)]) {
    assert.equal(portals.destination(outside, 'map_b'), undefined);
    assert.equal(portals.enteringChanger(outside, handoff), false);
  }
});

test('rejects ambiguous and disabled routes without substituting a nearby enabled map', () => {
  const fixtures = fixture({
    spawns: [prompt('forward', 0, 0), changer('to_b', 0, 20, 1, 3, 50, 'b_reject'),
      changer('to_c', 0, 20, 2, 3, 60, 'c_reject', { enabled: false })],
    paths: [waypoint('forward_drop', 0, 20)],
  });
  assert.equal(parsePortals(fixtures, config, options).routes.length, 0);
  assert.equal(parsePortals(fixtures, config.replace('forward_reject', 'c_reject'), options).routes.length, 0);
  assert.equal(parsePortals(fixtures, config.replace('forward_reject', 'b_reject'), options).routes.length, 1);

  const outOfScope = fixture({
    spawns: [prompt('forward', 0, 0), changer('to_c', 0, 20, 2, 3, 60, 'forward_reject')],
    paths: [waypoint('forward_drop', 0, 20)],
  });
  assert.equal(parsePortals(outOfScope, config, options).routes.length, 0);
  assert.equal(parsePortals(outOfScope, config, { levels: world }).routes[0].to, 'map_c');
});

test('checks source and destination graph identities and refuses unrelated waypoints', () => {
  const badArrivals = [
    { game: 2, vertex: 2, x: 60, level: 'map_b' },
    { game: 1, vertex: 99, x: 60, level: 'map_b' },
  ];
  for (const destination of badArrivals) {
    const malformed = fixture({
      spawns: [prompt('forward', 0, 0), changer('to_b', 0, 20, 1, 2, 50, 'forward_reject', { destination })],
      paths: [waypoint('forward_drop', 0, 20)],
    });
    assert.equal(parsePortals(malformed, config, options).routes.length, 0);
  }
  for (const path of [waypoint('forward_drop', 1, 20), waypoint('forward_drop', 0, 90), waypoint('forward_drop', 0, 20, 99)]) {
    const unrelated = fixture({
      spawns: [prompt('forward', 0, 0), changer('to_b', 0, 20, 1, 2, 50, 'forward_reject')], paths: [path],
    });
    assert.equal(parsePortals(unrelated, config, options).routes.length, 0);
  }
});

test('rejects malformed input and production loader rejects modified stock bytes', (t) => {
  assert.throws(() => parsePortals(fixture().subarray(0, -1), config, options), /truncated/);
  assert.throws(() => parsePortals(fixture(), `${config}\n[forward]\n`, options), /Duplicate portal section/);
  assert.throws(() => parsePortals(fixture(), config, { levels: ['map_a', 'map_a'] }), /distinct/);
  assert.throws(() => parsePortals(fixture(), config, { levels: ['map_d'] }), /Unknown portal level/);
  const parent = tmpdir();
  const folder = mkdtempSync(join(parent, 'zonem-portals-'));
  t.after(() => { if (dirname(folder) === parent) rmSync(folder, { recursive: true, force: true }); });
  const spawnPath = join(folder, 'all.spawn');
  const sectionsPath = join(folder, 'sr_teleport_sections.ltx');
  writeFileSync(spawnPath, fixture());
  writeFileSync(sectionsPath, config);
  assert.throws(() => loadLevelCrossTable(spawnPath,'map_a'), /pinned stock Anomaly/);
  assert.throws(() => loadPortals({ spawnPath, sectionsPath, ...options }), /pinned stock Anomaly/);
});

const replayReport = process.env.ZONEM_PORTAL_SOURCE_REPORT;
test('pinned stock source gate admits native approaches and preserves both verified recovery directions', { skip: !replayReport }, () => {
  const { levels, scripted } = JSON.parse(readFileSync('.local/portal-batch/combined-coverage.json', 'utf8'));
  const portals = loadPortals({ levels: Object.keys(levels), spawnPath: '.local/mapdata8/spawns/all.spawn',
    sectionsPath: '.local/mapdata8/configs/sr_teleport_sections.ltx' });
  assert.equal(portals.routes.length, scripted.length);
  for (const route of portals.routes) {
    assert.ok(portals.destination(route.trigger, route.to), route.id);
    assert.ok(portals.enteringChanger(route.trigger, route.handoff), route.id);
  }

  const { ok, trace, evidence } = JSON.parse(readFileSync(replayReport, 'utf8'));
  assert.equal(ok, true);
  assert.equal(evidence.completed, 32);
  let lastActor, prompts = 0;
  for (const line of readFileSync(trace, 'utf8').trim().split(/\r?\n/)) {
    const [, , type, time, level, id, ...values] = line.split(' ');
    if (type === 'actor') lastActor = { time: Number(time), ...at(level, ...values.map(Number)) };
    if (type !== 'prompt') continue;
    const route = portals.routes.find((entry) => entry.id === id);
    assert.ok(route, id);
    assert.equal(lastActor?.level, level, id);
    assert.ok(Number(time) - lastActor.time <= 500, id);
    const prompt = at(level, ...values.slice(3).map(Number));
    for (const pose of [lastActor, prompt]) {
      assert.deepEqual(portals.destination(pose, route.to), route.arrival, id);
      assert.ok(portals.enteringChanger(pose, route.handoff), id);
    }
    prompts++;
  }
  assert.equal(prompts, 32);

  const out = portals.routes.find(({ id }) => id === 'esc_space_restrictor_to_garbage_1');
  const back = portals.routes.find(({ id }) => id === 'gar_space_restrictor_to_escape_1');
  const lane = at(out.from, 26.35, 16.52, 674.4);
  assert.deepEqual(portals.destination(lane, out.to), out.arrival);
  assert.equal(portals.enteringChanger(lane, out.handoff), false);
  assert.equal(portals.destination({ ...lane, y: 18 }, out.to), undefined);
  assert.deepEqual(portals.destination(out.arrival, back.to), back.arrival);
});
