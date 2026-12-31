import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { surfaceMaps } from '../src/maps.mjs';

const pinned = {
  'sr_teleport_sections.ltx': '3866ea01486cce1498a9be57910a8eac36f45cebe2a5c8b673130f48ae813010',
  'txr_routes.script': '0c5a22ef4fb146e7281bc7e8f3def89411c6a88c9c6ae9b0ed63e21aadd8385f',
  'ui_sr_teleport.script': 'ebc6c5ac6b54cdc5e9de2f9b9566eb80318f984622ea2e17eb79e53129468dec',
  'sr_teleport_logic.ltx': '86fd073613ad859ab18c36602ee30970db8d3435d4d4b6ac15413b2be68663e8',
};

// Both source restrictors in each pair were checked in stock all.spawn for
// story identity and [logic] cfg = scripts\sr_teleport_logic.ltx.
const confirmPairs = [
  ['esc_space_restrictor_to_darkscape_1', 'ds_space_restrictor_to_escape'],
  ['esc_space_restrictor_to_garbage_1', 'gar_space_restrictor_to_escape_1'],
  ['esc_space_restrictor_to_marsh_1', 'mar_space_restrictor_to_escape_1'],
];
export const defaultPair = confirmPairs[0];
const label = /^[a-z0-9_]{1,128}$/;

function readPinned(path, file) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error(`Unexpected stock input for ${file}`);
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== pinned[file]) throw Error(`Stock hash mismatch for ${file}`);
  return bytes.toString('latin1');
}

export function parsePairedRouteGates(text) {
  const keyTable = /^local map_to_sec = \{([\s\S]*?)^\}/m.exec(text)?.[1];
  const discovery = /^local routes_start = \{([\s\S]*?)^\}/m.exec(text)?.[1];
  const routeTable = /^routes = \{([\s\S]*?)^\}/m.exec(text)?.[1];
  if (!keyTable || !discovery || !routeTable) throw Error('Missing stock route-discovery tables');
  const levels = new Map([...keyTable.matchAll(/\["(\w+)"\]\s*=\s*"(\w+)"/g)].map(([, key, level]) => [key, level]));
  const groups = new Map([...discovery.matchAll(/^\s*(\w+)\s*=\s*\{([\s\S]*?)^\s*\},?\s*$/gm)]
    .map(([, group, body]) => [group, new Set([...body.matchAll(/\{"(\w+)","(\w+)"\}/g)]
      .map(([, a, b]) => [a, b].sort().join('/')))]));
  if (!groups.has('general')) throw Error('Missing general route discovery group');
  const routes = new Map();
  let from;
  for (const line of routeTable.split(/\r?\n/)) {
    const block = /^\s*\["(\w+)"\]\s*=\s*\{\s*$/.exec(line);
    if (block) from = block[1];
    const edge = /^\s*\["(\w+)"\]\s*=\s*\{([^}]*)\}/.exec(line);
    if (!edge) continue;
    const to = edge[1];
    const pair = [from, to].sort().join('/');
    for (const [, id] of edge[2].matchAll(/"(\w+)"/g)) {
      routes.set(id, { from: levels.get(from), to: levels.get(to),
        groups: [...groups].filter(([, pairs]) => pairs.has(pair)).map(([group]) => group) });
    }
  }
  return { routes, groups: [...groups.keys()] };
}

export function parsePairedRouteSettings(text) {
  const result = new Map();
  let fields;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(';', 1)[0].trim();
    if (!line) continue;
    const header = /^\[([a-z0-9_]+)\]$/.exec(line);
    if (header) {
      if (result.has(header[1])) throw Error('Duplicate portal settings section');
      fields = new Map();
      result.set(header[1], fields);
    } else {
      const match = /^(\w+)\s*=\s*(.*)$/.exec(line);
      if (!match || !fields || fields.has(match[1])) throw Error('Invalid portal settings field');
      fields.set(match[1], match[2]);
    }
  }
  return result;
}

function worker(level, arrival) {
  const map = surfaceMaps[level];
  if (!map) throw Error(`No stock surface worker for ${level}`);
  // These are worker configuration hints only. Client travel still originates at the stock prompt.
  return { level, label: map.label, startup: map.overlay ? 'worker-overlay' : 'stock-location', arrival };
}

export function planPairedRoute({ audit, gates, settings, routeIds = defaultPair }) {
  if (!audit?.ok || !audit.complete || audit.version !== 1) throw Error('Expected a complete stock portal audit');
  if (routeIds.length !== 2 || !confirmPairs.some((pair) => pair.every((id) => routeIds.includes(id)))) {
    throw Error('Choose two reciprocal routes with verified stock confirmation logic');
  }
  const legs = routeIds.map((id) => {
    const route = audit.scripted.find((entry) => entry.id === id);
    const settingsFor = settings.get(id);
    const gate = gates.routes.get(id);
    const path = settingsFor?.get('path');
    const native = audit.native.find((entry) => entry.routes.includes(id));
    if (!route || route.lookup !== 'passed' || route.geometryStatus !== 'passed' || !route.silent ||
        native?.status !== 'cross-map' || native.geometryStatus !== 'passed' || !native.serializedEnabled ||
        !gate?.groups.includes('general') || route.from !== gate.from || route.to !== gate.to ||
        settingsFor?.get('enable') !== 'true' || settingsFor.has('position') || settingsFor.has('item') || !label.test(path ?? '')) {
      throw Error(`Route has no verified stock confirmation, default discovery and geometry evidence: ${id}`);
    }
    return { id, from: route.from, to: route.to, path, changer: route.changer, trigger: route.trigger,
      handoff: route.handoff, arrival: route.arrival, angles: native.angles, gate: { groups: gate.groups, logic: 'sr_teleport_logic.ltx',
        hasStockAutosave: settingsFor.get('autosave') === 'true' } };
  });
  if (legs[0].from !== legs[1].to || legs[0].to !== legs[1].from) throw Error('Expected a reciprocal stock route pair');
  const workers = [worker(legs[0].from, legs[1].arrival), worker(legs[0].to, legs[0].arrival)];
  const order = [0, 1].flatMap((leg) => ['alpha', 'bravo'].map((role) => ({ role, id: legs[leg].id, level: legs[leg].to })));
  return { version: 1, legs, workers, order, knownFactions: gates.groups };
}

export function readPairedRoutePlan({ audit, portalDir, unpacker, routeIds }) {
  const pin = (relative, file) => readPinned(join(unpacker, relative, file), file);
  const gates = parsePairedRouteGates(pin('scripts/scripts', 'txr_routes.script'));
  pin('scripts/scripts', 'ui_sr_teleport.script');
  pin('config/configs/scripts', 'sr_teleport_logic.ltx');
  const settings = parsePairedRouteSettings(readPinned(join(portalDir, 'configs', 'sr_teleport_sections.ltx'), 'sr_teleport_sections.ltx'));
  const stat = lstatSync(audit);
  if (!stat.isFile() || stat.size > 2 * 1024 ** 2) throw Error('Invalid or oversized portal audit');
  const report = readFileSync(audit, 'utf8');
  return planPairedRoute({ audit: JSON.parse(report), gates, settings, routeIds });
}
