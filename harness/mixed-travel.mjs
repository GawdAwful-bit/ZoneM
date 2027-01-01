import { destination, enteringChanger } from '../src/travel.mjs';
import { validPosition, validYaw } from '../src/world.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const fallback = { destination, enteringChanger };
const stockRouteIds = ['esc_space_restrictor_to_garbage_1', 'gar_space_restrictor_to_escape_1'];
export const mixedTravelItinerary = Object.freeze([garbage, cordon]);

// Human checkpoints match the private two-controller travel playtest. Each
// synthetic grid lane was checked against the stock graph and collision mesh.
const humanZ = [680, 677.5];
const lanes = [
  [674.4, [0, 1, 2, 3, 4, 5]],
  [675.2, [2, 3, 4, 5, 6]],
  [676.0, [2, 3, 4, 5, 6]],
  [676.8, [2, 3, 4, 5]],
  [677.6, [4, 5]],
  [678.4, [3, 4, 5, 6]],
  [679.2, [3, 4]],
  [680.8, [5, 6]],
];
const slots = lanes.flatMap(([z, columns]) => columns.map((column) => [Number((26.58 + 0.7 * column).toFixed(2)), z]));
const extraSlots = [
  [24.4, 679.2], [24.6, 681.4], [33.2, 680.0], [32.4, 677.2],
  [29.3, 682.2], [26.1, 680.6], [27.2, 682.8], [26.0, 682.0],
  [32.3, 681.0], [32.3, 678.2], [24.4, 680.2], [25.7, 679.6],
  [27.5, 680.6], [28.8, 681.2], [31.8, 680.2], [31.9, 676.4],
];
const motionMargin = 0.23; // mixed-soak moves up to four 0.055 m steps on X.
const standingDiameter = 0.60; // Two 0.30 m character radii from src/clearance.mjs.
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const standing = { stance: 'standing', endStance: 'standing', allowStep: true };

function checkedArrival(route, pose, expected) {
  const target = route.destination(pose, expected.level);
  // The fallback rounds the stock coordinates and uses its own heading.
  if (!target || target.level !== expected.level || !validPosition(target) || !validYaw(target) || distance(target, expected) > 0.01)
    throw Error(`Mixed travel would miss the default ${pose.level} to ${expected.level} route`);
  return target;
}

function checkLane(pose, otherEnd, route, geometry) {
  const ends = [-motionMargin, motionMargin].map((dx) => ({ ...pose, x: pose.x + dx }));
  const samples = [pose, ...ends];
  for (const sample of samples) {
    checkedArrival(fallback, sample, otherEnd);
    checkedArrival(route, sample, otherEnd);
    if (fallback.enteringChanger(pose, sample) || route.enteringChanger(pose, sample))
      throw Error(`Staging lane intersects the scripted handoff on ${pose.level}`);
  }
  if (!geometry) return;
  const allows = geometry.allowsMovement ?? geometry.allows;
  if (typeof allows !== 'function') throw Error(`Missing movement validator for ${pose.level}`);
  const [left, right] = ends;
  for (const [from, to] of [[left, right], [right, left]]) {
    if (!allows.call(geometry, from, to) || (geometry.allowsPlayerMove && !geometry.allowsPlayerMove(from, to, standing)))
      throw Error(`Blocked mixed travel movement at ${pose.level} ${pose.x}, ${pose.y}, ${pose.z}`);
  }
  for (const sample of samples) {
    if (geometry.nearestNode && !geometry.nearestNode(sample, { radius: 0.8, maxVertical: 0.25 }))
      throw Error(`Missing nearby stock floor node at ${sample.level} ${sample.x}, ${sample.y}, ${sample.z}`);
    if (geometry.allowsPlayerMove && !geometry.allowsPlayerMove(sample, sample, standing))
      throw Error(`Blocked mixed travel stance at ${sample.level} ${sample.x}, ${sample.y}, ${sample.z}`);
  }
}

export function planMixedTravel(mixed, { portals, geometry = {} } = {}) {
  const { humanIds, botIds, totalPlayers, relayOptions } = mixed ?? {};
  const extended = relayOptions?.allow48Connections === true;
  const botSlots = extended ? [...slots, ...extraSlots] : slots;
  if (!Array.isArray(humanIds) || humanIds.length !== 2 || !Array.isArray(botIds) || botIds.length < 6 ||
      botIds.length > botSlots.length || totalPlayers !== humanIds.length + botIds.length ||
      (extended && (totalPlayers !== 48 || relayOptions.maxConnections !== 48)))
    throw Error('Mixed travel needs a plan for 8 to 32 players or the opt-in 48-player plan');
  const ids = [...humanIds, ...botIds];
  if (ids.some((id) => typeof id !== 'string' || !idPattern.test(id)) || new Set(ids.map((id) => id.toLowerCase())).size !== ids.length)
    throw Error('Mixed travel player IDs must be valid and distinct');

  if (portals && (typeof portals.destination !== 'function' || typeof portals.enteringChanger !== 'function' ||
      !stockRouteIds.every((id, index) => portals.routes?.some((route) => route.id === id && route.silent === true &&
        route.from === mixedTravelItinerary[1 - index] && route.to === mixedTravelItinerary[index]))))
    throw Error('Expected the verified reciprocal stock Cordon and Garbage routes');

  const poses = ids.map((id, index) => {
    const [x, z] = index < 2 ? [28.68, humanZ[index]] : botSlots[index - 2];
    return Object.freeze({ id, level: cordon, x, y: 16.52, z, yaw: index % 2 ? -1.57 : 1.57 });
  });
  const initial = poses[0];
  const defaultGarbage = destination(initial, garbage);
  const defaultCordon = destination(defaultGarbage, cordon);
  const route = portals ?? fallback;
  const there = checkedArrival(route, initial, defaultGarbage);
  const back = checkedArrival(route, there, defaultCordon);
  const arrivals = Object.freeze({ [garbage]: Object.freeze({ ...there }), [cordon]: Object.freeze({ ...back }) });

  for (const pose of poses) checkLane(pose, there, route, geometry[cordon]);
  checkLane(there, back, route, geometry[garbage]);
  checkLane(back, there, route, geometry[cordon]);
  for (const [index, pose] of poses.entries()) {
    for (const peer of [...poses.slice(0, index), back]) {
      const gap = Math.hypot(Math.max(0, Math.abs(pose.x - peer.x) - 2 * motionMargin), pose.z - peer.z);
      // Keep the legacy swept centerlines distinct and reserve a full standing width around each new lane.
      if (gap === 0 || (index >= humanIds.length + slots.length && gap < standingDiameter))
        throw Error(`Mixed travel lane overlaps another lane at ${pose.level} ${pose.x}, ${pose.y}, ${pose.z}`);
    }
  }
  const maxPeerDistance = Math.max(...poses.flatMap((pose) => poses.map((peer) => distance(pose, peer)))) + 2 * motionMargin;
  const maxReturnDistance = Math.max(...poses.map((pose) => distance(back, pose))) + 2 * motionMargin;
  // The production visibility radius is at least 20 m.
  if (Math.max(maxPeerDistance, maxReturnDistance) > 10) throw Error('Mixed travel formation is outside the peer view budget');
  return Object.freeze({ zoneLevels: mixedTravelItinerary, poses: Object.freeze(poses), arrivals, maxPeerDistance, maxReturnDistance });
}

// The caller opens the fresh disposable world's SQLite connection before TLS.
export function checkpointMixedTravel(world, mixed, options) {
  const planned = planMixedTravel(mixed, options);
  const sessions = planned.poses.map((pose) => {
    const character = world.character(pose.id);
    if (character.spawn) throw Error(`Mixed travel requires an unseeded checkpoint for ${pose.id}`);
    return { characterId: character.id, pose };
  });
  world.checkpoint(sessions);
  return planned;
}
