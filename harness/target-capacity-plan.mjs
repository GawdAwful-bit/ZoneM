import { cordonSpawn } from '../src/world.mjs';

export const capacityCounts = [8, 16, 32];
export const stockTargetLimit = 8;

export function parseCounts(input) {
  const counts = input.split(',');
  if (new Set(counts).size !== counts.length || counts.some((count) => !capacityCounts.map(String).includes(count))) {
    throw Error('Use distinct --counts from 8,16,32');
  }
  return counts.map(Number);
}

export function planTargets(geometry, count, spacing = 20, crossTable) {
  if (!capacityCounts.includes(count) || !Number.isFinite(spacing) || spacing < 12 || spacing > 60)
    throw Error('Expected 8, 16, or 32 peers and horizontal spacing of 12–60 metres');
  if (crossTable && crossTable.length !== geometry.stats.nodes * 2)
    throw Error('Cordon AI graph and pinned all.spawn cross table have different node counts');

  const origin = cordonSpawn(0);
  const grid = [];
  for (let dx = -8; dx <= 8; dx++) {
    for (let dz = -8; dz <= 8; dz++) grid.push({ dx, dz, distance: dx ** 2 + dz ** 2 });
  }
  grid.sort((a, b) => a.distance - b.distance || a.dx - b.dx || a.dz - b.dz);
  const plan = [];
  for (const { dx, dz } of grid) {
    const node = geometry.nearestNode({ x: origin.x + dx * spacing * 1.25, y: origin.y,
      z: origin.z + dz * spacing * 1.25 }, { radius: 3, maxVertical: 25 });
    if (!node?.links.some((id) => id !== null)) continue;
    if (plan.some((other) => Math.hypot(node.x - other.x, node.z - other.z) < spacing)) continue;
    plan.push({ id: `peer-${String(plan.length + 1).padStart(2, '0')}`, level: origin.level,
      x: node.x, y: node.y, z: node.z, levelVertex: node.id,
      ...(crossTable && { gameVertex: crossTable.readUInt16LE(node.id * 2) }) });
    if (plan.length === count) return plan;
  }
  throw Error(`Cordon geometry supplied only ${plan.length} of ${count} separated positions`);
}
