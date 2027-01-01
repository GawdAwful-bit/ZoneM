# Static player capsule clearance

`loadClearance(folder, level)` reads a local CFORM v4 mesh and builds a tile index for one map. It uses the same `level.cform` that [geometry preparation](geometry-catalogue.md) produces. The sweep starts at the reported feet. The lower sphere has a 0.30 m nominal radius with 15 mm of clearance on walkable surfaces and 25 mm on steeper contacts. The narrower torso and head have a 0.25 m nominal radius with 15 mm of clearance. Faces entirely above the lower sphere's centre throughout the move are checked against the upper body. See [native contact trials](movement-obstructions.md) for the stock dimensions, measured compression and limitations. Standing height is 1.80 m and crouch height is 1.34 m. The server retains these conservative headroom limits when testing the narrower upper body, including at portal placements. These are approximations based on the stock standing and taller crouch entries in `actor.ltx`.

```js
import { loadClearance } from './src/clearance.mjs';

const clearance = loadClearance(geometryFolder, 'l01_escape');
const result = clearance.sweep(lastAcceptedPose, proposedPose, {
  stance: 'standing',
  endStance: 'crouch',
  allowStep: true,
});
```

The result includes `clear` and `kind`. `direct` and `step` indicate clear paths. `blocked` reports the first tested intersecting CFORM triangle and material ID for diagnostics. `stance` identifies a collision at the standing endpoint of a posture change. `invalid` covers invalid input, including a level tag that differs from the loaded map. `range` covers segments longer than 16 m. `stance` defaults to `standing`, `endStance` defaults to the starting stance, and step checks default to disabled.

The capsule axis sweeps a surface with a continuous distance check against the mesh. It tests wall crossings, edges, floors, ceilings, and stationary overlaps. For surfaces within 45 degrees of level, the lower cap accounts for slope contact from above while overhead and underside collisions still apply. The optional step check needs walkable support within 5 cm of both endpoints and a change in floor level of more than 5 cm and at most 30 cm. It tests a vertical lift, a horizontal traverse of up to 90 cm, and a vertical landing. A posture change tests the larger standing volume at the standing endpoint and sweeps using the crouched volume.

By default, every CFORM material is solid. Use `loadClearance(folder, level, { passableMaterials: [...] })` only with raw material IDs verified against the local physics material definitions. Physics materials, the shorter crouch box, dynamic objects, engine contact response, and climbing and jump timing can affect the engine result.

## Dedicated server

Set `playerClearance` in `server.cfg` with the local geometry directories that apply to your enabled maps.

- `off` is the default. The server uses its existing geometry checks and builds no capsule index.
- `audit` runs the capsule check and counts moves it would reject while leaving movement decisions to the existing checks.
- `enforce` runs the same check and rejects blocked movement with the normal position correction.

The capsule uses the actor's last accepted level and crouch flag. The server checks translation and stationary stance changes after sequence, speed, and thin-ray validation. It retains the original thin ray, sight checks, and trusted portal and spawn placement. Only enabled maps with configured local geometry are covered. Startup requires at least one covered map in `audit` or `enforce` mode and lists those maps in the server log.

The log records aggregate `checks`, `wouldReject`, and `rejected` counts per covered map every five seconds when there were checks, and once at shutdown for any remaining counts. These entries are available independently of `operatorReports`. They contain the mode, map, and counts.

Use `audit` to evaluate movement and trusted placement on your configured maps before enabling `enforce`. Stock authored arrivals can be slightly embedded before native settling. A sweep from an embedded accepted pose can reject each attempted departure. The three local examples below need a settled server pose before enforcement.

## Verification

`node --test test/clearance.test.mjs test/geometry.test.mjs` covers capsule edge contact, thin walls, overhead clearance, slope contact, vertical floor crossing, and step acceptance and rejection. Local probes found a segment with clear endpoints and blocked movement in both directions on each of the 24 stock surface meshes. They also swept each of the 71 authored arrivals in four cardinal directions. At least one 25 cm step cleared at 68 arrivals in both stances. The three blocked arrivals in Garbage, Dark Valley and Bar were roughly 5.5 to 7.4 cm below the intersecting walkable face. Diagnostic lifts of 6 to 7.5 cm cleared each arrival and at least one step. Those stock positions need a settled pose before capsule enforcement.
