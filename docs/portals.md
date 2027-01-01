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

`destination` uses the last server-accepted pose. It checks an authored prompt or native changer shape with a 2 m tolerance at each box face plane or at the sphere surface. The existing 18 m limit from a portal endpoint is an additional bound. The route supplies the destination pose and graph IDs. `enteringChanger` requires the same source contact evidence and a proposed same-map pose within 2 m of the authored handoff. This lets the native confirmation script finish its stock handoff without accepting the proposed move as the server pose.

The verified Cordon–Garbage pair also accepts a return or recovery request within 8 m horizontally and 1 m vertically of its reciprocal stock arrival, subject to the existing 18 m bound. This covers the staging lanes and reciprocal arrival used by the mixed travel harness. The recovery area applies only to destination selection. It cannot suppress a movement correction. [Mixed travel evidence](mixed-travel.md)

The loader checks the embedded game graph and cross tables for map and vertex ownership. It requires an enabled scripted section, a real restrictor, a same-map patrol waypoint, and a single native changer near that waypoint. It uses matching stock reject paths to disambiguate and limits an unlinked match to 6 m. Ambiguous or unsupported routes are omitted. The catalogue stores the resulting directed routes independently, so a valid outward route does not imply a valid return route.

`parsePortals(spawnBuffer, sectionsText, { levels })` is the structural parser used for fixtures. Use the pinned `loadPortals` entry point for server deployments.

## Source contact and server authority

The January 1 delayed Windows test used the updated portal checker in the disposable dedicated package and two native clients. Both players traversed Cordon to Darkscape and back via the stock prompts, sharing one running worker per occupied map. Both kept their sessions. The eight checks passed with 967 accepted moves, zero rejections, zero skipped snapshots and no tick overruns. The 17 focused tests also replayed the 32 recorded native crossings and retained all 82 catalogue routes. The relay ran locally. External latency and packet loss remain separate tests.

- CoP's `CLevelChanger::feel_touch_new` sends authored coordinates and graph vertices on living actor contact. `xrServer::OnMessage` invokes the game mode's transition and broadcasts success. `Level_network_messages.cpp` handles client reconnect. [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L112-L142) · [CoP server](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L536)
- xrRazom's `xrr_intercept_level_change` forwards peer transitions, and `xrr_level_handle_peer_request` guards transition readiness and validates the requested game vertex before injecting the engine message. The host drives a shared level transition. ZoneM resolves each authenticated player's destination from the stock catalogue using the accepted source pose. [xrRazom transition handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L1153)
- Monolith's `CGameObject::net_Spawn` applies the authored rotation. `CSpaceRestrictor::prepare` and `CCF_Shape::Contact` transform the stock sphere offsets and box faces for contact tests. The catalogue applies that transform and adds a margin to account for movement samples taken before the native prompt. [Monolith spawn transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/GameObject.cpp#L441) · [Monolith restrictor](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/space_restrictor.cpp#L143) · [Monolith native shape contact](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/xr_collide_form.cpp#L521)

Shape admission is a geometric check on the server's accepted pose. It gives no independent proof of a client's dialog, quest state or native callback. Servers without pinned portal data still use the built-in two-map routes.

The regression replay retained all 82 catalogue routes. Each of the 32 stock contacts passed on the prompt pose and the last sampled actor pose, with the expected arrival and handoff. The pinned mixed-travel check also passed all 32 staging lanes. Live paired travel with the updated gate still needs a run. [Native tour evidence](portal-gated-drive.md#january-1-native-runs) · [Mixed travel evidence](mixed-travel.md)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$env:ZONEM_PORTAL_SOURCE_REPORT = '.local/portal250/report.json'
$env:ZONEM_MIXED_TRAVEL_PORTALS = '.local/mapdata8'
$env:ZONEM_MIXED_TRAVEL_GEOMETRY = '.local/geometry13/stock-surface/levels'
node --test --test-concurrency=1 test/portals.test.mjs test/portal-coverage.test.mjs test/travel.test.mjs test/mixed-travel.test.mjs
```
