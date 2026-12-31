import { surfaceLevels } from './maps.mjs';
import { destination } from './travel.mjs';
import { cordonSpawn, validPosition, validYaw } from './world.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const supported = new Set(surfaceLevels);
const garbageRoute = 'esc_space_restrictor_to_garbage_1';

export function parseMapRotation(value) {
  const order = value ? value.split(',').map((level) => level.trim()) : [];
  if (new Set(order).size !== order.length || order.some((level) => level !== cordon && level !== garbage))
    throw Error('mapRotation must list distinct l01_escape or l02_garbage levels');
  return order;
}

export function createStockRotation({ order = [], levels, portals, geometry, garbageGeometry } = {}) {
  if (!order.length) return undefined;
  const starts = {};
  if (order.includes(garbage)) {
    // Use the stock arrival beside the client's proven Garbage bootstrap point.
    const from = { level: cordon, x: 27.48445, y: 16.519125, z: 681.51361 };
    const stock = verifiedSpawn(destination(from, garbage), garbage);
    if (portals) {
      const route = portals.routes?.find(({ id, from, to }) => id === garbageRoute && from === cordon && to === garbage);
      if (!route?.arrival) throw Error('Missing verified Garbage rotation arrival');
      const pose = verifiedSpawn(route.arrival, garbage);
      if (Math.hypot(pose.x - stock.x, pose.y - stock.y, pose.z - stock.z) > 0.1)
        throw Error('Verified Garbage rotation arrival disagrees with the stock bootstrap');
      starts[garbage] = pose;
    } else {
      starts[garbage] = stock;
    }
    checkSpawnExit(starts[garbage], garbageGeometry);
  }
  if (order.includes(cordon)) {
    checkSpawnExit(cordonSpawn(0), geometry);
    checkSpawnExit(cordonSpawn(1), geometry);
  }
  return createRotation({ order, levels, starts });
}

function checkSpawnExit(spawn, geometry) {
  if (geometry && ![[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]].some(([x, z]) =>
    geometry.allows(spawn, { ...spawn, x: spawn.x + x, z: spawn.z + z })))
    throw Error(`Rotation spawn has no clear exit in ${spawn.level} geometry`);
}

function levelSet(levels, label) {
  if (!Array.isArray(levels) || levels.length > supported.size) throw Error(`Invalid ${label}`);
  const result = new Set(levels);
  if (result.size !== levels.length || [...result].some((level) => !supported.has(level)))
    throw Error(`Invalid ${label}: expected distinct supported surface levels`);
  return result;
}

function verifiedSpawn(spawn, level) {
  if (!spawn || spawn.level !== level || !validPosition(spawn) || !Number.isFinite(spawn.yaw) || !validYaw(spawn))
    throw Error(`Invalid rotation spawn for ${level}`);
  const { x, y, z, yaw } = spawn;
  return { level, x, y, z, yaw };
}

export function createRotation({ order = [], levels = [cordon], starts = {} } = {}) {
  const available = levelSet(levels, 'enabled levels');
  const configured = levelSet(order, 'rotation order');
  if (!available.has(cordon)) throw Error('Enabled levels must include Cordon');
  const rotation = Object.freeze([...configured]);
  const spawns = new Map();
  for (const level of rotation) {
    if (!available.has(level)) throw Error(`Rotation level is not enabled: ${level}`);
    if (level !== cordon) spawns.set(level, verifiedSpawn(starts[level], level));
  }

  let index = 0;
  let turn = {};
  const planned = new WeakMap();

  function plan({ slot, resume, saved }) {
    const source = resume != null ? 'resume' : saved != null ? 'saved' : rotation.length ? 'rotation' : 'default';
    let spawn = resume ?? saved;
    if (spawn == null) {
      const level = rotation[index] ?? cordon;
      if (level === cordon) {
        if (!Number.isSafeInteger(slot) || slot < 0) throw Error('Invalid Cordon spawn slot');
        spawn = cordonSpawn(slot);
      } else {
        spawn = spawns.get(level);
      }
    } else {
      if (!available.has(spawn.level)) throw Object.assign(Error('Spawn zone unavailable'), { code: 'ZONE_UNAVAILABLE' });
      if (!validPosition(spawn) || !validYaw(spawn)) throw Error('Invalid returning spawn');
    }

    const decision = Object.freeze({ source, spawn: Object.freeze({ ...spawn }) });
    planned.set(decision, source === 'rotation' ? turn : null);
    return decision;
  }

  // Call only after the synchronous admission and checkpoint have succeeded.
  function commit(decision) {
    if (!planned.has(decision)) throw Error('Unknown or committed rotation plan');
    const plannedTurn = planned.get(decision);
    planned.delete(decision);
    if (plannedTurn === null) return false;
    if (plannedTurn !== turn) throw Error('Stale rotation plan');
    index = (index + 1) % rotation.length;
    turn = {};
    return true;
  }

  return Object.freeze({ order: rotation, plan, commit });
}
