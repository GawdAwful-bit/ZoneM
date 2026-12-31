# Mixed soak travel staging

`harness/mixed-travel.mjs` seeds a new disposable mixed-playtest world at the first stock Cordon–Garbage crossing. It keeps Alpha and Bravo at the positions used by the private two-controller travel playtest and puts up to 30 synthetic peers on distinct nearby lanes. It stages all characters in one production world checkpoint before TLS opens.

## Integrate before dedicated startup

```js
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkpointMixedTravel } from './mixed-travel.mjs';

const { database } = loadConfig(root);
mkdirSync(dirname(database), { recursive: true });
const db = new DatabaseSync(database);
let travel;
try {
  travel = checkpointMixedTravel(openWorld(db), mixed);
} finally {
  db.close();
}

// Keep the real two-zone dedicated startup and existing shared relay.
host = await run(root, { simulation });
// In the existing runMixedSoak options, pass zoneLevels: travel.zoneLevels.
```

`mixed` is the result of `planMixedSoak`. Call checkpointing once for the original startup and reuse that database through restarts. The helper rejects an already checkpointed member of the cohort. `planMixedTravel(mixed, options)` produces the same layout without a database. Both functions return `poses`, `arrivals`, `zoneLevels` and the maximum peer and return distances. The exported `mixedTravelItinerary` is `['l02_garbage', 'l01_escape']`. Reuse or concatenate it for repeated legs. The two native clients can remain in Cordon to observe the synthetic peer leave and return.

With `portalDir` set on the dedicated server, pass the matching `loadPortals` result as `{ portals }`. The helper checks both named silent routes and asks the configured resolver for every staging lane and both arrivals. It also checks the built-in fallback. You can pass the server-equivalent validators as `{ geometry: { l01_escape: cordonGeometry, l02_garbage: garbageGeometry } }`. This reruns the bidirectional movement checks for the current geometry. Keep both workers configured and allow at least two resident zones.

## Route and timing

The stock catalogue pairs `esc_space_restrictor_to_garbage_1` and `gar_space_restrictor_to_escape_1` with their native changers. The arrivals use Garbage game/level vertices `764 / 188617` and Cordon vertices `369 / 338146`. The fallback and catalogue agree on these arrival coordinates to within 1 cm and use different headings. The helper retains the active resolver's heading. Each staging lane and both arrivals allow 23 cm of movement in either X direction to cover the current mixed soak's 22 cm steps. Including that margin, the 32-player formation has an 8.12 m peer diameter, and the Cordon arrival is within 8.04 m of every staged peer. The production visibility radius starts at 20 m. These checks cover the seeded and returned positions. Repeated reconnects can shift a bot's motion center when the server restores the last accepted position.

Use `zoneTimeoutMs` of 150–180 seconds for a cold destination worker. The dedicated startup can wait 120 seconds for native population readiness after launching the worker. For a resident-worker protocol round trip, start with 15–20 seconds per leg and retain the separate scene and view checks in `runMixedSoak`. If the human games also load the destination, use the existing native playtest's longer arrival and replica waits. Prior private tests saw cold native starts in 17.92–27.93 seconds and a native Cordon–Garbage contact round trip at 8.69 and 7.34 seconds per leg. Those timings came from a separate one-process native test. Extend the enclosing playtest deadline to cover any cold legs. [Native portal smoke test](portal-live.md) · [Native changer contact](portal-contact.md)

## References and verification

- CoP PvP checks the shared match map and sends `M_CHANGE_LEVEL_GAME` for a reconnect. The native `CLevelChanger` sends authored graph vertices, coordinates and angles for `M_CHANGE_LEVEL`, which `xrServer::OnMessage` accepts through the game mode. The TLS test checks the corresponding ZoneM admission path and asserts the authored landing. [CoP map and reconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L416-L443) · [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L111-L142)
- xrRazom intercepts peer changer contact and rejects a queued transition while a host load or peer restore is in flight. Its saved-position restore checks the current map and uses small spawn offsets near the host. The staging grid uses Cordon-specific positions and keeps the 32 peers clear of the scripted handoff. The test checks Cordon interest while one traveller transfers independently. [xrRazom level transitions](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp)
- Pinned Monolith's `CLevelChanger::feel_touch_new` writes the native destination fields and `CALifeUpdateManager::change_level` handles the engine transition. ZoneM's stock loader matches these fields through the graph and cross tables. The helper checks both routing directions and uses ZoneM's current production `travel` transition in the TLS fixture. [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121-L145) · [Monolith level save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175) · [ZoneM stock catalogue](portals.md)

```powershell
# Optional pinned stock inputs for the geometry and catalogue test
$env:ZONEM_MIXED_TRAVEL_PORTALS = '.local/mapdata8'
$env:ZONEM_MIXED_TRAVEL_GEOMETRY = '.local/geometry13/stock-surface/levels'
node --test --test-concurrency=1 test/mixed-travel.test.mjs test/travel.test.mjs
```

All six tests passed with the stock inputs. The TLS fixture admitted 32 saved characters, accepted movement from all of them, and completed two round trips on one TLS session. Both observers saw the traveller depart and return under a 20 m server interest radius. Each worker started once in the fixture. The stock test separately checked all lanes and both arrivals with the graph, static mesh, and standing capsule validator. The fixture uses synthetic peers and stub workers. See the native run below for the corresponding real-worker checks.

### Native run command

Use `--worker CORDON --garbage GARBAGE --native --lag --background --mixed 32 --mixed-seconds 90 --mixed-restart --compact` on the private paired harness with two distinct, provisioned worker folders. The first outbound synthetic trial lost the connection after 15 seconds on a cold start. It had paused all traffic while waiting. The production bridge already pings every two seconds while changing maps. The synthetic client now keeps that heartbeat active while motion and scene requests pause. Every completed leg records the ping count. The dedicated authentication and idle timeouts are unchanged.

CoP and pinned Monolith Level_network.cpp carry ping data in updates. xrRazom xrr_net_health.cpp tracks peer latency and xrr_net_level_change.cpp coordinates host-led level loads. ZoneM's per-player TLS travel flow needs its own client heartbeat throughout the destination wait.

### Real clients and workers

The 90-second Windows rehearsal passed all 27 checks with two DX11 clients, 30 synthetic players and the built-in Cordon and Garbage routes. Movement acknowledgements took 17 ms at p95 on each leg of the synthetic round trip. The cold destination took 19.19 seconds with nine heartbeats. The return took 560 ms. Two individual reconnects, a shared outage (4.19 seconds to recover) and a dedicated server and Cordon worker restart (30.23 seconds) completed. Both real games then travelled in sequence and checked peer disappearance and reappearance without a fresh login. The run recorded no rejected moves or excess worker starts. These are local results with simulated link conditions.

Use `--mixed-trips 5 --mixed-seconds 7500` for four scheduled round trips at 25-minute intervals and a final round trip after the timed portion. The harness accepts 1–33 trips with both maps, splits the duration evenly and rejects trips scheduled exactly at the outage or restart. Cold travel can extend the wall time. Each trip checks the same connection, destination and interest views.
