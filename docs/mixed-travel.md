# Mixed soak travel staging

`harness/mixed-travel.mjs` seeds a new disposable mixed-playtest world at the first stock Cordon–Garbage crossing. It keeps Alpha and Bravo at the positions used by the private two-controller travel playtest and puts up to 30 synthetic peers on distinct nearby lanes. The 48-player opt-in appends 16 synthetic lanes and preserves every original checkpoint. The helper stages all characters in one production world checkpoint before TLS opens.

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

`mixed` is the result of `planMixedSoak`. Use `planMixedSoak(48, undefined, { allow48Connections: true })` for two native clients and 46 synthetic peers. Pass its `relayOptions` to the shared loopback relay. Call checkpointing once for the original startup and reuse that database through restarts. The helper rejects an already checkpointed member of the cohort. `planMixedTravel(mixed, options)` produces the same layout without a database. Both functions return `poses`, `arrivals`, `zoneLevels` and the maximum peer and return distances. The exported `mixedTravelItinerary` is `['l02_garbage', 'l01_escape']`. Reuse or concatenate it for repeated legs. The two native clients can remain in Cordon to observe the synthetic peer leave and return.

With `portalDir` set on the dedicated server, pass the matching `loadPortals` result as `{ portals }`. The helper checks both named silent routes and asks the configured resolver for every staging lane and both arrivals. It also checks the built-in fallback. You can pass the server-equivalent validators as `{ geometry: { l01_escape: cordonGeometry, l02_garbage: garbageGeometry } }`. This reruns the bidirectional movement checks for the current geometry. Keep both workers configured and allow at least two resident zones.

## Route and timing

The stock catalogue pairs `esc_space_restrictor_to_garbage_1` and `gar_space_restrictor_to_escape_1` with their native changers. The arrivals use Garbage game/level vertices `764 / 188617` and Cordon vertices `369 / 338146`. The fallback and catalogue agree on these arrival coordinates to within 1 cm and use different headings. The helper retains the active resolver's heading. Each staging lane and both arrivals allow 23 cm of movement in either X direction to cover the current mixed soak's 22 cm steps. The 48-player formation including motion has a 9.35 m peer diameter and a maximum 8.03 m distance from the Cordon arrival. The fixture limit is 10 m and production visibility starts at 20 m.

The added Cordon lanes leave at least 0.77 m between their swept centerlines and all other swept lanes, including the Cordon return arrival. That exceeds the standing capsule diameter of 0.60 m. The legacy lane centerlines remain at least 0.24 m apart through motion and rely on ZoneM's non-colliding remote visuals. The two unchanged stock arrival points serve one traveller at a time. Repeated reconnects can shift a bot's motion center when the server restores the last accepted position.

Use `zoneTimeoutMs` of 150–180 seconds for a cold destination worker. The dedicated startup can wait 120 seconds for native population readiness after launching the worker. For a resident-worker protocol round trip, start with 15–20 seconds per leg and retain the separate scene and view checks in `runMixedSoak`. If the human games also load the destination, use the existing native playtest's longer arrival and replica waits. Prior private tests saw cold native starts in 17.92–27.93 seconds and a native Cordon–Garbage contact round trip at 8.69 and 7.34 seconds per leg. Those timings came from a separate one-process native test. Extend the enclosing playtest deadline to cover any cold legs. [Native portal smoke test](portal-live.md) · [Native changer contact](portal-contact.md)

## References and verification

- CoP PvP's `CheckPlayerMapName` checks the shared match map and `ReconnectPlayer` sends `M_CHANGE_LEVEL_GAME`. The native `CLevelChanger` sends authored graph vertices, coordinates and angles for `M_CHANGE_LEVEL`, which `xrServer::OnMessage` accepts through the game mode. ZoneM checkpoints the cohort once, then keeps the traveller on the same session while the other clients stay in Cordon. [CoP map and reconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L416-L443) · [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L111-L142)
- xrRazom's `xrr_level_send_peer_request` sends authored destinations. `xrr_level_handle_peer_request` checks the graph vertex and injects the host's level change after checking the host and peer loading states. ZoneM uses a map-specific staging grid clear of the scripted handoff because a traveller changes zones independently of the two observers. [xrRazom level transitions](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L1121-L1198)
- Pinned Monolith's `CLevelChanger::feel_touch_new` writes the native destination fields and `CALifeUpdateManager::change_level` applies them to the host actor. ZoneM retains both authored landings and uses the stock level graph and collision mesh to verify the existing and additional Cordon lanes and both maps' arrivals. The stock loader matches destination fields through the graph and cross tables. [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121-L145) · [Monolith level save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175) · [ZoneM stock catalogue](portals.md)

```powershell
# Optional pinned stock inputs for the geometry and catalogue test
$env:ZONEM_MIXED_TRAVEL_PORTALS = '.local/mapdata8'
$env:ZONEM_MIXED_TRAVEL_GEOMETRY = '.local/geometry13/stock-surface/levels'
node --test --test-concurrency=1 test/mixed-travel.test.mjs test/travel.test.mjs
```

All nine tests passed with the stock inputs. The stock test checked the center and both endpoints of all 48 Cordon lanes and both stock arrivals against `level.ai` and the standing capsule validator. It swept each segment in both directions against `level.cform` and checked catalogue and fallback routing at each sample. The 32- and 48-client loopback TLS fixtures admitted every saved character, accepted movement from every lane and completed two same-session round trips each. The 48-client traveller started in the last added lane. Both observers saw departure and return under a 20 m server interest radius. Each stub worker started once. The 48-player native rehearsal remains pending.

### TLS admission and first view

Windows CI job `53165568406` reported a timeout waiting for a full Cordon view. The test's 13.987-second duration includes the fixture outside the former 2.6-second wait. That wait covered TLS setup, checkpoint admission and the first full roster. The failure message did not identify the stage that ran out of time.

CoP and pinned Monolith `xrServer::SendConnectionData` send existing entities during connection setup, and the client tracks `M_SV_CONFIG_FINISHED` separately. xrRazom checks `CLIENT_READY` against the host's level and tracks `PEER_LIVE` separately before it releases the transition barrier. ZoneM admits a checkpoint and sends `welcome` before the tick loop builds the client's roster. The harness waits for each of those milestones explicitly before sending movement or starting travel. [CoP connection setup](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_CL_connect.cpp#L67-L117) · [Monolith connection setup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_CL_connect.cpp#L67-L117) · [xrRazom peer readiness](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L1329-L1345)

The 32- and 48-client tests still open their connections in one burst. They allow up to 7 seconds from the first connection for all checkpoint welcomes, then 2.6 seconds for every client's exact Cordon roster. Movement and each travel wait retain the 2.6-second phase deadline under a 20-second test deadline. Timeout diagnostics identify the phase, welcome and complete-view counts, server online and rejection counts, and a sample of incomplete clients. The delayed loopback regression uses 800 ms of one-way latency to push admission beyond the old shared budget while requiring the complete eight-client roster. The updated 48-client test also passed three isolated Windows reruns. The original CI load was unavailable for a local replay.

### Native run command

Use `--worker CORDON --garbage GARBAGE --native --lag --background --mixed 32 --mixed-seconds 90 --mixed-restart --compact` on the private paired harness with two distinct, provisioned worker folders. The first outbound synthetic trial lost the connection after 15 seconds on a cold start. It had paused all traffic while waiting. The production bridge already pings every two seconds while changing maps. The synthetic client now keeps that heartbeat active while motion and scene requests pause. Every completed leg records the ping count. The dedicated authentication and idle timeouts are unchanged.

CoP and pinned Monolith Level_network.cpp carry ping data in updates. xrRazom xrr_net_health.cpp tracks peer latency and xrr_net_level_change.cpp coordinates host-led level loads. ZoneM's per-player TLS travel flow needs its own client heartbeat throughout the destination wait.

### Real clients and workers

The 90-second Windows rehearsal passed all 27 checks with two DX11 clients, 30 synthetic players and the built-in Cordon and Garbage routes. Movement acknowledgements took 17 ms at p95 on each leg of the synthetic round trip. The cold destination took 19.19 seconds with nine heartbeats. The return took 560 ms. Two individual reconnects, a shared outage (4.19 seconds to recover) and a dedicated server and Cordon worker restart (30.23 seconds) completed. Both real games then travelled in sequence and checked peer disappearance and reappearance without a fresh login. The run recorded no rejected moves or excess worker starts. These are local results with simulated link conditions.

Use `--mixed-trips 5 --mixed-seconds 7500` for four scheduled round trips at 25-minute intervals and a final round trip after the timed portion. The harness accepts 1–33 trips with both maps, splits the duration evenly and rejects trips scheduled exactly at the outage or restart. Cold travel can extend the wall time. Each trip checks the same connection, destination and interest views.
