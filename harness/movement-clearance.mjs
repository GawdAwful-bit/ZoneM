import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClearance } from '../src/clearance.mjs';
import { loadGeometry } from '../src/geometry.mjs';
import { destination, enteringChanger } from '../src/travel.mjs';
import { move } from '../src/world.mjs';
import { withMovementFixture } from './movement-clearance-fixture.mjs';

const cordon = 'l01_escape';
const garbage = 'l02_garbage';
const modes = ['off', 'audit', 'enforce'];
const pose = (x, y, z, level = cordon, flags = 0) => ({ x, y, z, level, yaw: 0, flags });
const cordonPortal = pose(27.48445, 16.519125, 681.51361);
const cordonHandoff = pose(31.243, 18.003, 694.07);
const garbageHandoff = pose(38.087, 0.456, -339.488, garbage);

function load(root, level) {
  return loadGeometry(join(root, level), level, {
    createPlayerMoveCheck(mesh, name, materials) {
      return createClearance(mesh, name, materials).sweep;
    },
  });
}

function newPlayer(start) {
  return { pose: start, ack: 0, credit: 2, movedAt: 0 };
}

function evaluate(player, packet, now, geometry, mode) {
  const { allowsPlayerMove: sweep, ...thin } = geometry;
  let capsule;
  const code = move(player, packet, now, mode === 'off' ? thin : {
    ...thin,
    allowsPlayerMove(from, to, options) {
      capsule = sweep(from, to, options);
      return capsule.clear || mode === 'audit';
    },
  });
  return { code: code ?? null, capsule: capsule ?? null };
}

const report = (name, at, to, options = {}) => ({ name, at, to, ...options });
const travel = (name, at, level) => ({ name, at, level });

function replay(geometries, mode, { start, steps }) {
  const player = newPlayer(start);
  let seq = 0;
  return steps.map(({ name, at, to, level, prediction, repeat }) => {
    const legalBefore = player.pose;
    if (level) {
      const arrival = destination(legalBefore, level);
      if (arrival) {
        Object.assign(player, newPlayer({ ...legalBefore, ...arrival }), { movedAt: at });
        seq = 0;
      }
      return { name, at, requestedLevel: level, decision: arrival ? 'travel' : 'denied', legal: player.pose,
        ack: player.ack };
    }
    const { x, y, z, yaw, flags } = to;
    const reported = { seq: repeat ? seq : ++seq, x, y, z, yaw, flags };
    const predicted = prediction ?? to;
    const geometry = geometries[legalBefore.level];
    const { code, capsule } = evaluate(player, reported, at, geometry, mode);
    // Mirror the playtest movement branch. A rejected report in the native
    // handoff window keeps the accepted pose without sending a correction.
    let decision = 'accepted';
    if (code === 'TOO_FAST' || code === 'OBSTRUCTED') {
      decision = enteringChanger(legalBefore, reported) ? 'handoff' : 'correction';
    } else if (code) decision = 'error';
    return { name, at, predicted, reported, legalBefore, legal: player.pose, ack: player.ack, code, capsule,
      decision, clientAfter: decision === 'correction' ? player.pose : predicted };
  });
}

const slope = (x) => pose(x, (x + 2) / 4, 4.2);
const syntheticCases = {
  slopeBushAndTrunk: {
    start: slope(-0.05),
    steps: [
      report('leave foliage uphill', 100, slope(0.6), { prediction: slope(0.7) }),
      report('predict through trunk', 200, slope(2)),
      report('resume downhill after correction', 300, slope(-0.5)),
      report('ignore duplicate', 400, slope(-0.6), { repeat: true }),
    ],
  },
  wallCorner: {
    start: pose(-0.6, 0, 1.15),
    steps: [report('graze wall end', 100, pose(0.6, 0, 1.15)), report('back away', 200, pose(-0.6, 0, 1.6))],
  },
  wallContact: {
    start: pose(-0.6, 0, 0),
    steps: [
      report('contact wall', 100, pose(0, 0, 0)),
      report('depart on opposite side', 200, pose(0.6, 0, 0)),
    ],
  },
  standUnderCeiling: {
    start: pose(-2.5, 0, 0, cordon, 1),
    steps: [report('stand without translation', 100, pose(-2.5, 0, 0)),
      report('clear ceiling while crouched', 200, pose(-1.5, 0, 0, cordon, 1)),
      report('stand in the open', 300, pose(-1.5, 0, 0))],
  },
  remoteTravel: {
    start: pose(-0.05, 0, -2.5),
    steps: [report('leave foliage', 100, pose(0.6, 0, -2.5)), report('predict remote handoff', 200, cordonHandoff),
      travel('request travel from remote accepted pose', 300, garbage)],
  },
  portal: {
    start: pose(26.75, cordonPortal.y, cordonPortal.z),
    steps: [report('approach through foliage', 100, cordonPortal),
      report('native handoff ahead of movement budget', 200, cordonHandoff),
      travel('request Garbage', 300, garbage),
      report('first report on destination', 400, pose(30.5, 0.48908, -326.3, garbage)),
      report('predict through destination wall', 500, pose(31.6, 0.48908, -326.3, garbage))],
  },
};

function replayModes(geometries, cases) {
  return Object.fromEntries(modes.map((mode) => [mode, Object.fromEntries(
    Object.entries(cases).map(([name, scenario]) => [name, replay(geometries, mode, scenario)]),
  )]));
}

export function replaySyntheticMovement() {
  return withMovementFixture((root) => replayModes({ [cordon]: load(root, cordon), [garbage]: load(root, garbage) },
    syntheticCases));
}

function stockBushCrossings(geometry) {
  const counts = { interactionBlocked: 0, solid: 0, foliage: 0, solidCorrections: 0, foliageAccepted: 0,
    foliageWouldReject: 0, foliageEnforcedCorrections: 0, foliageShotsBlocked: 0, auditHitsByMaterial: {} };
  // Match the stock Rookie Village regression grid. The nav height estimates
  // feet positions and can differ from native support by several centimetres.
  for (let x = -234; x < -212; x += 0.25) {
    for (let z = -178; z < -145; z += 0.25) {
      const node = geometry.nearestNode({ x, y: -20, z }, { radius: 0.6, maxVertical: 2 });
      if (!node) continue;
      const a = pose(x, node.y, z), b = pose(x + 0.5, node.y, z);
      if (geometry.allows(a, b)) continue;
      counts.interactionBlocked++;
      const foliage = geometry.allowsMovement(a, b);
      if (foliage) counts.foliage++;
      else counts.solid++;
      for (const [from, to] of [[a, b], [b, a]]) {
        const packet = { x: to.x, y: to.y, z: to.z, seq: 1 };
        const player = newPlayer(from);
        const { code, capsule } = evaluate(player, packet, 100, geometry, 'audit');
        if (!foliage) {
          if (code === 'OBSTRUCTED' && player.pose === from && player.ack === 0) counts.solidCorrections++;
          continue;
        }
        if (!code && player.pose.x === to.x && player.ack === 1) counts.foliageAccepted++;
        if (capsule?.clear === false) {
          counts.foliageWouldReject++;
          const material = capsule.material ?? capsule.kind;
          counts.auditHitsByMaterial[material] = (counts.auditHitsByMaterial[material] ?? 0) + 1;
        }
        if (evaluate(newPlayer(from), packet, 100, geometry, 'enforce').code === 'OBSTRUCTED')
          counts.foliageEnforcedCorrections++;
        if (!geometry.clearShot({ ...from, y: from.y + 0.85 }, { ...to, y: to.y + 0.85 }))
          counts.foliageShotsBlocked++;
      }
    }
  }
  return counts;
}

export function replayStockMovement(root) {
  const geometries = { [cordon]: load(root, cordon), [garbage]: load(root, garbage) };
  const garbagePortal = destination(cordonPortal, garbage);
  const exits = [[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]];
  const portalCases = {};
  for (const [start, handoff, target] of [[cordonPortal, cordonHandoff, garbage], [garbagePortal, garbageHandoff, cordon]]) {
    const arrival = destination(start, target);
    for (const [dx, dz] of exits) {
      portalCases[`${target}:${dx},${dz}`] = {
        start,
        steps: [report('native handoff ahead of movement budget', 100, handoff), travel('request destination', 200, target),
          report('depart authored arrival', 300, { ...arrival, x: arrival.x + dx, z: arrival.z + dz, flags: 0 })],
      };
    }
  }
  return { rookieVillage: stockBushCrossings(geometries[cordon]), portal: replayModes(geometries, portalCases) };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { 'geometry-root': { type: 'string' } } });
    const result = values['geometry-root'] ? { stock: replayStockMovement(values['geometry-root']) } :
      { synthetic: replaySyntheticMovement() };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
