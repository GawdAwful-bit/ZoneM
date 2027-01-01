# Paired stock route rehearsal

Cordon ↔ Darkscape is the default third-map rehearsal. The stock `txr_routes.script` general group includes `esc` ↔ `dsc`, and both directed route IDs appear in its route table. Both source restrictors reference `scripts\sr_teleport_logic.ltx` in stock `all.spawn`. That logic runs `sr_teleport` on actor entry, and the ordinary stock UI asks the player to confirm. Both pinned LTX sections use a patrol handoff and `enable = true`, with no inline position or item requirement. This is evidence for default discovery and the authored route. Runtime availability still depends on the current actor, stock UI and game state.

| Source prompt | Stock handoff waypoint | Authored arrival | GVID / LVID |
| --- | --- | --- | --- |
| Cordon `373.60, 19.10, -46.90` | `esc_space_restrictor_to_darkscape_drop` | Darkscape `-602.02, -2.27, -399.34` | `1385 / 1519` |
| Darkscape `-614.99, 1.07, -385.66` | `ds_space_restrictor_to_escape_drop` | Cordon `346.87, 15.01, -28.19` | `621 / 617140` |

Darkscape already passed separate native worker startup, and the portal tour passed the Cordon-to-Darkscape authored arrival inside one saved world. The expanded map verification also passed the catalogue and geometry checks in both directions. The [paired native harness](paired-route-live.md) now drives both stock confirmations automatically. [Expanded map checks](map-verification.md) · [Native tour](portal-live.md)

## Offline plan and optional staging

```powershell
$env:TEMP = 'E:\ZoneM\.local\temp98'
$env:TMP = $env:TEMP
node harness/paired-route.mjs plan
node harness/paired-route.mjs stage --work .local/paired-route-darkscape
```

The first command uses the existing [combined stock audit](portal-batch.md) and hashes four small stock gate files from the local extractions. The default stock inputs are `.local/portal-batch/combined-coverage.json`, `.local/mapdata8`, and `.local/unpacker`. Use `--audit`, `--portal-dir` and `--unpacker` to select equivalent files. The second command writes only a manifest and role-specific observer overlays in the new work folder. It opens no game installation or profile and starts no process.

The same planner accepts `--forward ID --back ID` for the reciprocal Cordon–Garbage route 1 or Cordon–Great Swamps route 1. These pairs were checked against the same stock confirmation logic. It rejects directions without verified default discovery, authored arrivals and static geometry. The plan identifies the registered worker startup label and source-specific arrival separately. `dasc_sawwill` is the stock Darkscape worker's startup label.

## Disposable paired run

1. Use separate disposable games and profiles for Alpha and Bravo. Use the existing private dedicated worker setup with `simulationGame`, `garbageGame`, `darkscapeGame`, and `portalDir` populated. The dedicated validator requires the Cordon/Garbage worker pair even for the Darkscape itinerary. Use at least three resident slots if keeping all three maps resident. The linked map guide documents the matching local geometry settings. [Worker configuration](map-verification.md)
2. Copy each generated `zonem_paired_route_probe.script` into its corresponding disposable game's `gamedata/scripts` folder. Preserve the other scripts and use fresh private profiles and saves. Keep the stock open-all-routes setting disabled. Start the two clients using their existing private invite flow. Attach the bridge recorder below to the normal `controller.play(..., { onEvent })` callbacks. The stock bridge reports the actual native map change and accepts the server's existing placement policy.
3. Walk both actors to the marked Cordon approach and observe each other. Alpha uses the regular prompt and confirms. Wait until both views show separation. Bravo then follows through the same prompt. Wait for both to see each other in Darkscape. Walk to the Darkscape return approach and repeat the order. Allow both views to settle after each leg and check the final reunion in Cordon. Follow the actual route markers and use the planned prompt coordinates as landmarks. The scripted waypoints are evidence of where the stock confirmation put the actor.

Use one recorder for both callbacks so bridge evidence preserves their relative order. Keep the invite, source game and profile handling in the existing disposable launch code.

```js
import { readFileSync } from 'node:fs';
import { openPairedRouteBridgeTrace } from './harness/paired-route.mjs';

const root = '.local/paired-route-darkscape';
const { tag } = JSON.parse(readFileSync(`${root}/plan.json`, 'utf8'));
const trace = openPairedRouteBridgeTrace(`${root}/bridge.ndjson`, tag, { disposable: true });
const alphaEvents = (frame) => trace.onEvent('alpha', frame);
const bravoEvents = (frame) => trace.onEvent('bravo', frame);
// Pass the two functions as the corresponding controller.play onEvent options.
// Call trace.close() after the two clients have stopped delivering frames.
```

```powershell
node harness/paired-route.mjs verify --manifest .local/paired-route-darkscape/plan.json --alpha $alphaNativeTrace --bravo $bravoNativeTrace --bridge .local/paired-route-darkscape/bridge.ndjson
```

Use each disposable client's `Game/appdata/zonem/paired-route-alpha.txt` or `paired-route-bravo.txt` as its native trace. The observer records a sampled approach, stock prompt and confirmation, actual native transition packet and three settled arrival samples. It restores the packet cursor before invoking the existing stock callback. Only match and visibility fields from the private bridge enter the separate trace. The verifier checks exactly one welcome per client, the four ordered host admissions with authored coordinates and graph IDs, separation in both views, and reunion in both views. The overlay issues no actor placements, level-change requests, prompts or route unlocks. Profile and stock source files remain outside the staging operation.

## Reference decisions and evidence

- CoP sends the authored coordinates and graph vertices from `CLevelChanger::feel_touch_new` through the game server and reconnects in `CLevel::ClientReceive`. The match operates on a shared level. The paired verifier retains the distinction between stock contact and a server-accepted map. [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L112) · [Server dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L536) · [Client reconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L297)
- xrRazom intercepts peer contact and suppresses it behind the load screen. The host coordinates the common level transition, clears peer readiness, and the peer drops its old replica world before boot. ZoneM keeps separate active workers so Alpha can leave and Bravo can stay. Both views must show the split and later reunion. [Host and peer request](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L220-L256) · [Peer teardown](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L625-L648)
- Pinned Monolith sends the native changer's authored destination and invokes the original Anomaly before-change callback. Stock `ui_sr_teleport` checks discovery, then runs the stock patrol handoff after user confirmation. The ZoneM bridge requests travel when it observes the new native level. Its server resolves the destination from the last accepted pose and the selected stock route. The verifier compares each layer against the same route and graph IDs. [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121) · [Lua hook](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175-L185) · [ZoneM bridge](../client/bridge.mjs) · [ZoneM server](../src/server.mjs)

The stock offline plan resolved the two reciprocal Darkscape directions and the optional Great Swamps pair. Tests cover gate refusal, trace and packet matching, staged overlay isolation, preserving the stock callback cursor, and the two-client host and peer views. No native paired run has been performed with this observer. It supports repeatable manual execution and verification once two disposable clients and the three workers are available.

```powershell
node --test --test-concurrency=1 test/paired-route.test.mjs test/portals.test.mjs test/portal-contact.test.mjs
```

For follow-ups, recheck CoP PvP server and client, xrRazom host and peer, and pinned Monolith alongside the current ZoneM flow using the [reference guide](references.md). Run the focused suite before changing roadmap status. Keep game assets, credentials, private profiles and evidence traces out of Git.
