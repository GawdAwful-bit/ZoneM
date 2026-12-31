import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClearance } from '../src/clearance.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { createPortalPlacement } from '../src/movement-placement.mjs';
import { loadPortals } from '../src/portals.mjs';
import { move } from '../src/world.mjs';

const directions = [[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]];

function movesFrom(start, destinations, geometry) {
  return destinations.map(({ x, y, z }) => {
    const player = { pose: start, movedAt: 0, credit: 2, ack: 0 };
    const code = move(player, { x, y, z, seq: 1 }, 100, geometry);
    return { code: code ?? null, ack: player.ack };
  });
}

export function replayArrival(authored, place, geometry) {
  const placement = place(authored);
  if (placement.kind !== 'settled') return { kind: placement.kind };
  const settled = placement.pose;
  const destinations = directions.map(([dx, dz]) => ({ ...settled, x: settled.x + dx, z: settled.z + dz }));
  const before = movesFrom(authored, destinations, geometry);
  const after = movesFrom(settled, destinations, geometry);
  return { kind: placement.kind, liftM: placement.lift, triangle: placement.contact.triangle,
    material: placement.contact.material, before, after };
}

export function replayStockPlacements({ geometryRoot, portalDir, targets }) {
  const levels = readdirSync(geometryRoot, { withFileTypes: true }).filter((item) => item.isDirectory()).map(({ name }) => name);
  if (targets && targets.some((level) => !levels.includes(level))) throw Error('Unknown geometry map for portal replay');
  const { routes } = loadPortals({ spawnPath: join(portalDir, 'spawns', 'all.spawn'),
    sectionsPath: join(portalDir, 'configs', 'sr_teleport_sections.ltx'), levels });
  const selected = targets ? routes.filter((route) => targets.includes(route.to)) : routes;
  const counts = { routes: selected.length, clear: 0, settled: 0, obstructed: 0, unverified: 0 };
  const affected = [];
  for (const level of new Set(selected.map(({ to }) => to))) {
    let place;
    const geometry = loadGeometry(join(geometryRoot, level), level, { createPlayerMoveCheck(mesh, map, materials) {
      const { sweep } = createClearance(mesh, map, materials);
      place = createPortalPlacement(mesh, map, sweep);
      return (from, to, stance) => sweep(from, to, stance).clear;
    } });
    for (const route of selected.filter(({ to }) => to === level)) {
      const result = replayArrival(route.arrival, place, geometry);
      counts[result.kind]++;
      if (result.kind !== 'clear') affected.push({ route: route.id, level, ...result });
    }
  }
  return { counts, affected };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      'geometry-root': { type: 'string', default: '.local/geometry13/stock-surface/levels' },
      'portal-dir': { type: 'string', default: '.local/mapdata8' },
    } });
    const result = replayStockPlacements({ geometryRoot: values['geometry-root'], portalDir: values['portal-dir'],
      targets: positionals.length ? positionals : undefined });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
