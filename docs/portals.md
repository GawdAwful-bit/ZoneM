# Stock portal catalogue

Set `portalDir` in server.cfg to the extraction root with both maps configured. Loading fails if either stock input fails verification. An empty setting uses the built-in two-map routes.

The catalogue derives directed map routes from the operator's local Anomaly 1.5.3 data. It pairs a scripted confirmation restrictor with its same-map handoff and the native level changer's arrival. Keep extracted game files outside the source tree and release packages.

## Extract the stock inputs

Use the converter in a local stock Anomaly folder and choose a separate, server-local output folder.

```powershell
$anomaly = 'C:\Games\Anomaly'
$out = 'C:\ZoneM-data\portals'
$converter = Join-Path $anomaly 'tools\converter.exe'
& $converter -unpack -xdb (Join-Path $anomaly 'db\configs\spawns.db0') -flt all.spawn -dir $out
& $converter -unpack -xdb (Join-Path $anomaly 'db\configs\configs.db0') -flt sr_teleport_sections.ltx -dir $out
```

The resulting paths are `spawns/all.spawn` and `configs/sr_teleport_sections.ltx` under the output folder. The loader checks the SHA-256 of both files against stock 1.5.3 and requires the original extracted bytes.

## Integration

```js
import { loadPortals } from './portals.mjs';

const portals = loadPortals({
  spawnPath,
  sectionsPath,
  levels: ['l01_escape', 'l02_garbage'],
});

const arrival = portals.destination(lastAcceptedPose, requestedLevel);
const isScriptedHandoff = portals.enteringChanger(lastAcceptedPose, proposedPose);
```

Pass only levels with a prepared server worker. `levels` and `routes` are immutable. Each route has a stock `id` (restrictor name), `changer`, `spawnId`, `from`, `to`, `silent` and `graphPoint`. `trigger`, `handoff`, `nativeTrigger` and `arrival` contain `level`, `x`, `y`, `z`, `levelVertexId` and `gameVertexId`. `arrival` also contains `yaw`, the native arrival angle's Y component normalized to radians in `[-π, π]`.

`destination` uses the last server-accepted pose and picks the nearest eligible route for the requested level within 18 m of its prompt, drop waypoint, or native trigger. It returns a fresh copy of the stock arrival or `undefined`. `enteringChanger` checks whether a proposed same-map position is within 2 m of that route's stock handoff while the accepted source pose remains nearby. This supports the scripted placement that precedes engine travel. Keep the existing authentication, sequence, speed, destination-worker checks and server-owned spawn handling. The catalogue does not inspect the client's dialog state or execute a level change.

The loader checks the embedded game graph and cross tables for map and vertex ownership. It requires an enabled scripted section, a real restrictor, a same-map patrol waypoint, and a single native changer near that waypoint. It uses matching stock reject paths to disambiguate and limits an unlinked match to 6 m. Ambiguous or unsupported routes are omitted. The catalogue stores the resulting directed routes independently, so a valid outward route does not imply a valid return route.

`parsePortals(spawnBuffer, sectionsText, { levels })` is the structural parser used for fixtures. Use the pinned `loadPortals` entry point for server deployments.

```powershell
node --test test/portals.test.mjs
```
