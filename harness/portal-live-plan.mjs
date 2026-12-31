import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { surfaceLevels } from '../src/maps.mjs';
import { loadPortalInventory } from '../src/portal-inventory.mjs';

export const origin = 'l01_escape';

function shortest(outgoing, from, accept) {
  const seen = new Set([from]);
  const queue = [{ level: from, path: [] }];
  for (const { level, path } of queue) {
    if (accept(level)) return path;
    for (const edge of outgoing.get(level) ?? []) {
      if (seen.has(edge.target)) continue;
      seen.add(edge.target);
      queue.push({ level: edge.target, path: [...path, edge] });
    }
  }
}

export function planPortalTour(levels, records, waypoints = []) {
  if (!Object.hasOwn(levels, origin) || waypoints.some((level) => !Object.hasOwn(levels, level))) {
    throw Error('Expected Cordon and stock waypoint level IDs in the inventory');
  }
  const outgoing = new Map();
  const edges = records.filter(({ status, geometryStatus }) => status === 'cross-map' && geometryStatus === 'passed')
    .sort((a, b) => Number(!!b.routes.length) - Number(!!a.routes.length) || a.objectId - b.objectId);
  for (const edge of edges) {
    const from = edge.source.level;
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from).push(edge);
  }
  const visited = new Set([origin]);
  const legs = [];
  let current = origin;
  function append(path) {
    for (const { objectId, name, source, target, arrival, angles, routes } of path) {
      legs.push({ step: legs.length + 1, objectId, name, from: source.level, to: target, arrival, angles, routes });
      current = target;
      visited.add(target);
    }
  }

  if (waypoints.length) {
    for (const next of [...waypoints, origin]) {
      const path = shortest(outgoing, current, (level) => level === next);
      if (!path) throw Error(`No verified directed path from ${current} to ${next}`);
      append(path);
    }
  } else {
    const returnable = new Set(Object.keys(levels).filter((level) => shortest(outgoing, level, (next) => next === origin)));
    for (let path; (path = shortest(outgoing, current, (level) => returnable.has(level) && !visited.has(level)));) append(path);
    append(shortest(outgoing, current, (level) => level === origin));
  }
  return { start: origin, legs, visited: [...visited], unvisited: Object.keys(levels).filter((level) => !visited.has(level)),
    coldStarts: surfaceLevels.filter((level) => Object.hasOwn(levels, level)),
    coldStartUnavailable: Object.keys(levels).filter((level) => !surfaceLevels.includes(level)) };
}

export function planFromPortalAudit(report, portalDir, waypoints) {
  const { levels, native } = loadPortalInventory({ spawnPath: join(portalDir, 'spawns', 'all.spawn'),
    sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx') });
  if (report.version !== 1 || !report.ok || !report.complete || !isDeepStrictEqual(report.levels, levels) ||
      report.native?.length !== native.length) throw Error('Expected a complete stock portal batch audit');
  const byId = new Map(native.map((record) => [record.objectId, record]));
  const records = report.native.map(({ geometry, geometryStatus, ...record }) => {
    const original = byId.get(record.objectId);
    if (!isDeepStrictEqual(original, record)) throw Error(`Portal audit differs from pinned spawn at object ${record.objectId}`);
    byId.delete(record.objectId);
    if (geometryStatus === 'passed' && (!geometry.source?.inBounds || !geometry.source.rejectsOtherLevel ||
        !geometry.arrival?.inBounds || !geometry.arrival.rejectsOtherLevel || !geometry.arrival.acceptedSteps?.length)) {
      throw Error(`Missing passing geometry samples at object ${record.objectId}`);
    }
    return { ...original, geometryStatus };
  });
  return { ...planPortalTour(levels, records, waypoints), levels };
}
