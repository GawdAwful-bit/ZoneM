// Offline check using local stock l05_bar level.ai and level.cform, all.spawn, and configs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [terrain, spawnFile, configs] = process.argv.slice(2);
assert(terrain && spawnFile && configs, "Usage: node server/checks/business-ground.mjs <l05_bar directory> <all.spawn> <configs directory>");
const source = readFileSync(new URL("../../modules/packages/zm_business/gamedata/scripts/zm_sites.script", import.meta.url), "utf8");
const sites = Object.fromEntries(Array.from(source.matchAll(/^    (\w+) = \{([\s\S]*?)^    \},/gm), ([, id, body]) => {
  const site = { map: body.match(/map = "([^"]+)"/)?.[1], clerk: body.match(/clerk = "([^"]+)"/)?.[1] };
  for (const point of ["entry", "outside", "counter", "low", "high"]) {
    site[point] = body.match(new RegExp(point + " = \\{([^}]+)\\}"))?.[1].split(",").map(Number);
    assert(site[point]?.length === 3 && site[point].every(Number.isFinite), `${id} ${point}`);
  }
  return [id, site];
}));
assert(sites.rostok_bar && sites.rostok_east_yard);

const ai = readFileSync(join(terrain, "level.ai"));
const nodeCount = ai.readUInt32LE(4);
assert.equal(ai.readUInt32LE(0), 10);
assert.equal(ai.length, 56 + 23 * nodeCount);
const cell = ai.readFloatLE(8);
const [x0, y0, z0] = [16, 20, 24].map(offset => ai.readFloatLE(offset));
const width = Math.round((ai.readFloatLE(36) - z0) / cell) + 1;
const yFactor = ai.readFloatLE(12) / 65535;
const nodes = Array.from({ length: nodeCount }, (_, index) => {
  const offset = 56 + 23 * index;
  const packed = ai.readUIntLE(offset + 18, 3);
  return {
    point: [x0 + Math.floor(packed / width) * cell, y0 + yFactor * ai.readUInt16LE(offset + 21), z0 + packed % width * cell],
    links: [[0, 0], [2, 7], [5, 6], [8, 5]].map(([start, shift]) => ai.readUInt32LE(offset + start) >>> shift & 0x7fffff),
  };
});
const difference = (a, b) => a.map((value, axis) => value - b[axis]);
const distance = (a, b) => Math.hypot(...difference(a, b));
const within = (point, { low, high }) => point.every((value, axis) => value >= low[axis] && value <= high[axis]);
const above = ([x, y, z], height) => [x, y + height, z];

function nearest(point) {
  let nearestIndex;
  let minimum = 0.4;
  for (const [index, node] of nodes.entries()) {
    const error = distance(point, node.point);
    if (error < minimum) {
      nearestIndex = index;
      minimum = error;
    }
  }
  assert.notEqual(nearestIndex, undefined, `No navigation node near ${point}`);
  return nearestIndex;
}

function localRoute(start, destination, site) {
  const queue = [start];
  const seen = new Set(queue);
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    if (current === destination) return true;
    for (const next of nodes[current].links) {
      if (next >= nodes.length || seen.has(next) || distance(nodes[next].point, site.entry) > 9) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

const mesh = readFileSync(join(terrain, "level.cform"));
const triangleStart = 36 + mesh.readUInt32LE(4) * 12;
assert.equal(mesh.length, triangleStart + mesh.readUInt32LE(8) * 16);
const floatVector = (data, offset) => [0, 4, 8].map(field => data.readFloatLE(offset + field));
// Keep local triangles for floor, headroom and sight-line checks.
const triangles = [];
for (let offset = triangleStart; offset < mesh.length; offset += 16) {
  const triangle = [0, 4, 8].map(field => floatVector(mesh, 36 + 12 * mesh.readUInt32LE(offset + field)));
  const nearSite = Object.values(sites).some(({ entry }) => entry.every((coordinate, axis) =>
    !triangle.every(point => point[axis] < coordinate - 9) &&
    !triangle.every(point => point[axis] > coordinate + 9)));
  if (nearSite) triangles.push(triangle);
}
const dot = ([x, y, z], [a, b, c]) => x * a + y * b + z * c;
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];

function crossesMesh(start, end) {
  const direction = difference(end, start);
  return triangles.some(([a, b, c]) => {
    const edge1 = difference(b, a);
    const edge2 = difference(c, a);
    const perpendicular = cross(direction, edge2);
    const determinant = dot(edge1, perpendicular);
    if (Math.abs(determinant) < 1e-7) return false;
    const origin = difference(start, a);
    const u = dot(origin, perpendicular) / determinant;
    if (u < 0 || u > 1) return false;
    const normal = cross(origin, edge1);
    const v = dot(direction, normal) / determinant;
    const t = dot(edge2, normal) / determinant;
    return v >= 0 && u + v <= 1 && t >= 0 && t <= 1;
  });
}

for (const [id, site] of Object.entries(sites)) {
  const { entry, outside, counter } = site;
  assert.equal(site.map, "l05_bar");
  assert(within(entry, site) && !within(outside, site) && !within(counter, site), `${id} staff and public points overlap`);
  assert(distance(outside, counter) < 2.5, `${id} counter is out of reach`);
  const publicNode = nearest(outside);
  const staffNode = nearest(entry);
  assert(localRoute(publicNode, staffNode, site) && localRoute(staffNode, publicNode, site), `${id} staff route`);
  for (const point of [entry, outside]) {
    assert(crossesMesh(above(point, 0.2), above(point, -0.25)), `${id} missing floor at ${point}`);
    assert(!crossesMesh(above(point, 0.2), above(point, 1.75)), `${id} blocked standing space at ${point}`);
  }
  assert(!crossesMesh(above(outside, 1.55), counter), `${id} public sight line is obstructed`);
  assert.equal(crossesMesh(above(outside, 0.8), above(entry, 0.8)), Boolean(site.clerk), `${id} staff/public collision boundary`);
}

function chunks(buffer) {
  const result = new Map();
  for (let offset = 0; offset < buffer.length;) {
    const end = offset + 8 + buffer.readUInt32LE(offset + 4);
    assert(end <= buffer.length);
    result.set(buffer.readUInt32LE(offset), buffer.subarray(offset + 8, end));
    offset = end;
  }
  return result;
}

function stringAt(buffer, offset = 0) {
  const end = buffer.indexOf(0, offset);
  assert(end >= offset);
  return buffer.toString("ascii", offset, end);
}

const spawn = chunks(readFileSync(spawnFile));
const graph = spawn.get(4);
assert.equal(graph[0], 10);
let vertexStart = 28;
let barLevel;
for (let index = 0; index < graph[27]; index++) {
  const name = stringAt(graph, vertexStart);
  vertexStart += name.length + 13;
  const levelId = graph[vertexStart++];
  if (name === "l05_bar") barLevel = levelId;
  vertexStart += stringAt(graph, vertexStart).length + 17;
}
assert.notEqual(barLevel, undefined);
const onBar = id => id < graph.readUInt16LE(1) && graph[vertexStart + 42 * id + 24] === barLevel;
const bar = sites.rostok_bar;
const yard = sites.rostok_east_yard;
assert.equal(bar.clerk, "bar_barman");
assert.equal(yard.clerk, undefined);
const worker = source.match(/worker = "(zm_[a-z0-9_]+_clerk)"/)?.[1];
assert.equal(worker, "zm_east_yard_clerk");
const readMod = file => readFileSync(new URL("../../modules/packages/zm_business/gamedata/configs/"+file,import.meta.url), "utf8");
const definition = readMod("mod_system_zm_business.ltx");
assert(definition.includes(`[${worker}]:stalker_silent`) && definition.includes("scripts\\"+worker+".ltx"));
assert.doesNotMatch(definition, /story_id/);
const defaults = readFileSync(join(configs, "creatures", "spawn_sections_general.ltx"), "utf8");
assert.match(defaults, /\[stalker_silent\]:stalker[\s\S]*?character_profile\s*=\s*sim_default_stalker_0/);
const job = readMod("scripts/"+worker+".ltx");
const wp = job.match(/pt1\s*=.*pos:([\d.,-]+) look:([\d.,-]+)/);
assert.deepEqual(wp[1].split(",").map(Number), yard.entry);
assert.deepEqual(wp[2].split(",").map(Number), yard.outside);
assert.match(job, /active = beh@stand/);
assert.match(job, /meet = no_meet/);
assert(within(nodes[nearest(yard.entry)].point, yard), "Clerk's navigation cell must be inside the business");
const npc = "bar_visitors_barman_stalker_trader";
const npcConfig = readFileSync(join(configs, "creatures", "spawn_sections_bar.ltx"), "utf8");
const jobConfig = readFileSync(join(configs, "scripts", "bar", "bar_barman.ltx"), "utf8");
assert.match(npcConfig, new RegExp(`^story_id\\s*=\\s*${npc}\\s*$`, "m"));
assert.match(jobConfig, new RegExp(`^suitable = .*check_npc_name\\(${npc}\\)`, "m"));

let clerkWaypoints = 0;
for (const data of chunks(chunks(spawn.get(3)).get(1)).values()) {
  const path = chunks(data);
  const name = stringAt(path.get(0));
  const waypoints = chunks(chunks(path.get(1)).get(1));
  for (const waypoint of waypoints.values()) {
    const packet = chunks(waypoint).get(1);
    const offset = stringAt(packet).length + 1;
    if (!onBar(packet.readUInt16LE(offset + 20))) continue;
    const point = floatVector(packet, offset);
    if (/^bar_visitors_barman_(hole|zone_\d)_walk$/.test(name)) {
      assert(within(point, bar), `${name} lies beyond the staff bounds`);
      clerkWaypoints++;
    }
    assert(distance(point, yard.entry) > 3 && distance(point, yard.outside) > 3, `Stock waypoint near East Yard pitch (${name})`);
  }
}
assert(clerkWaypoints >= 7, "Stock Barkeep walk paths missing");

for (const object of chunks(chunks(spawn.get(1)).get(1)).values()) {
  const packet = chunks(chunks(object).get(1)).get(0);
  const section = stringAt(packet, 4);
  const name = stringAt(packet, 5 + section.length);
  const offset = 6 + section.length + name.length;
  const point = floatVector(packet, offset + 2);
  if (distance(point, yard.entry) > 8 && distance(point, yard.outside) > 8) continue;
  assert.equal(packet.readUInt16LE(offset + 36), 128, `Unexpected stock spawn format for ${name}`);
  const clientSize = packet.readUInt16LE(offset + 42);
  if (!onBar(packet.readUInt16LE(offset + 48 + clientSize))) continue;
  const clearance = section.startsWith("zone_") ? 8 : 3;
  assert(distance(point, yard.entry) > clearance && distance(point, yard.outside) > clearance, `Stock spawn near East Yard pitch (${name})`);
}
console.log("PASS 100 Rads clerk job, counter, public sight line and staff route. PASS East Yard ground, access and stock spawn clearance.");
