import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePairedRouteGates, parsePairedRouteSettings } from './paired-route-plan.mjs';

const pinned = {
  'sr_teleport_sections.ltx': '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010',
  'txr_routes.script': '0c5a22ef4fb146e7281bc7e8f3def89411c6a88c9c6ae9b0ed63e21aadd8385f',
  'ui_sr_teleport.script': 'ebc6c5ac6b54cdc5e9de2f9b9566eb80318f984622ea2e17eb79e53129468dec',
  'sr_teleport_logic.ltx': '86fd073613ad859ab18c36602ee30970db8d3435d4d4b6ac15413b2be68663e8',
};

const previouslySampled = new Set(['esc_space_restrictor_to_garbage_1', 'gar_space_restrictor_to_escape_1']);
const token = /^[a-z0-9_]{1,128}$/;
const arrivalKeys = ['level', 'levelVertexId', 'gameVertexId', 'x', 'y', 'z'];

function readSmall(path, maximum) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > maximum) throw Error(`Expected a bounded local file at ${path}`);
  return readFileSync(path);
}

function stock(folder, file) {
  const bytes = readSmall(join(folder, file), 256 * 1024);
  if (createHash('sha256').update(bytes).digest('hex') !== pinned[file]) throw Error(`Stock hash mismatch for ${file}`);
  return bytes.toString('latin1');
}

function eligible(audit, gates, sections) {
  const edges = [], gaps = [];
  for (const [id, gate] of gates.routes) {
    if (!gate.groups.includes('general')) continue;
    const route = audit.scripted.find((entry) => entry.id === id);
    const settings = sections.get(id);
    const path = settings?.get('path');
    if (!route || route.lookup !== 'passed' || route.geometryStatus !== 'passed' || !route.silent ||
        route.from !== gate.from || route.to !== gate.to || !token.test(route.changer) ||
        settings?.get('enable') !== 'true' || !token.test(path ?? '') || settings.has('position') || settings.has('item')) {
      gaps.push({ id, reason: 'missing verified scripted direction or unconditional stock section' });
      continue;
    }
    const same = audit.native.filter(({ source, arrival }) => source.level === route.from &&
      arrivalKeys.every((key) => arrival[key] === route.arrival[key]));
    const [native] = same;
    if (same.length !== 1 || !native.routes.includes(id) || native.name !== route.changer || native.status !== 'cross-map' ||
        native.geometryStatus !== 'passed' || !native.serializedEnabled || !native.silent) {
      gaps.push({ id, reason: 'missing unique enabled and silent native destination' });
      continue;
    }
    edges.push({ id, from: route.from, to: route.to, changer: route.changer, path, trigger: route.trigger,
      handoff: route.handoff, arrival: route.arrival, angles: native.angles, gate: { groups: gate.groups } });
  }
  return { edges, gaps };
}

function nearest(outgoing, origin, accept) {
  const queue = [{ level: origin, path: [] }], visited = new Set([origin]);
  for (const { level, path } of queue) {
    if (accept(level)) return path;
    for (const edge of outgoing.get(level) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      queue.push({ level: edge.to, path: [...path, edge] });
    }
  }
}

export function planGatedPortalBatch({ audit, gates, sections, start = 'l01_escape', requested = [] }) {
  if (!audit?.ok || !audit.complete || audit.version !== 1 || !Object.hasOwn(audit.levels, start)) {
    throw Error('Expected a complete pinned portal audit and a stock start map');
  }
  const { edges, gaps } = eligible(audit, gates, sections);
  const byId = new Map(edges.map((edge) => [edge.id, edge]));
  const outgoing = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }
  if (requested.length && (new Set(requested).size !== requested.length || requested.some((id) => !byId.has(id)))) {
    throw Error('Choose distinct directions with verified default discovery and native geometry');
  }
  const targets = requested.length ? requested.map((id) => byId.get(id)) : edges.filter(({ id }) => !previouslySampled.has(id));
  const pending = new Set(targets.map(({ id }) => id));
  const legs = [];
  let current = start;
  function append(path, prescribed) {
    for (const edge of path) {
      const target = prescribed === undefined ? pending.delete(edge.id) : edge.id === prescribed && pending.delete(edge.id);
      legs.push({ ...edge, step: legs.length + 1, target });
      current = edge.to;
    }
  }

  if (requested.length) {
    for (const edge of targets) {
      const route = nearest(outgoing, current, (level) => level === edge.from);
      if (!route) throw Error(`No default-discovery path to ${edge.id}`);
      append(route, null);
      append([edge], edge.id);
    }
  } else {
    // Restrict the tour to the start's round-trip component, including connectors.
    const returns = new Set(Object.keys(audit.levels).filter((level) => nearest(outgoing, level, (map) => map === start)));
    while (pending.size) {
      const path = nearest(outgoing, current, (level) => (outgoing.get(level) ?? [])
        .some((edge) => pending.has(edge.id) && returns.has(edge.to)));
      if (!path) break;
      append(path);
      const next = outgoing.get(current).find((edge) => pending.has(edge.id) && returns.has(edge.to));
      if (next) append([next]);
    }
  }
  const back = nearest(outgoing, current, (level) => level === start);
  if (!back || !legs.length || legs.length > 256) throw Error('No bounded stock round trip for the selected routes');
  append(back, null);
  for (const id of pending) gaps.push({ id, reason: 'no default-discovery round trip from start' });
  return { version: 1, start, legs, gaps, targetCount: targets.length - pending.size, knownFactions: gates.groups };
}

export function readGatedPortalBatch({ audit, portalDir, unpacker, start, requested }) {
  const gates = parsePairedRouteGates(stock(join(unpacker, 'scripts/scripts'), 'txr_routes.script'));
  stock(join(unpacker, 'scripts/scripts'), 'ui_sr_teleport.script');
  stock(join(unpacker, 'config/configs/scripts'), 'sr_teleport_logic.ltx');
  const sections = parsePairedRouteSettings(stock(join(portalDir, 'configs'), 'sr_teleport_sections.ltx'));
  return planGatedPortalBatch({ audit: JSON.parse(readSmall(audit, 2 * 1024 ** 2)), gates, sections, start, requested });
}
