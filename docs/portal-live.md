# Native portal smoke test

On Windows with Node.js 24, first prepare the [combined stock portal audit](portal-batch.md). The planner checks its native records against freshly read pinned stock inputs. The default inputs are `.local/portal-batch/combined-coverage.json` and `.local/mapdata8`. The dry run reads no game installation and prints the plan.

```powershell
node harness/portal-live.mjs
node harness/portal-live.mjs l02_garbage
node harness/portal-live.mjs l03u_agr_underground jupiter pripyat zaton
```

The default tour selects directed edges with verified static endpoint samples. It prefers a production-scripted changer when choosing between otherwise interchangeable native directions. It visits 33 distinct maps in 54 native legs from and back to Cordon. Positional engine map IDs are ordered waypoints. The planner finds a directed path between each waypoint and returns to Cordon at the end. `fake_start` has no inbound edge in the audited graph and appears as unvisited. The runner records a bootstrap observation separately when the probe sees the actor there.

## Launch on the game host

Use a closed, verified, disposable Anomaly `Game` as the source. Replace the example source path. Each output folder must be new, outside the source Game, and have an existing parent. The harness provisions its own worker with the normal provisioner and runs one native process at a time. Native level-change autosaves and logs stay in that private copy.

```powershell
$source = 'E:/Test/DisposableZoneM/Game'

# Short Cordon to Garbage to Cordon travel check
node harness/portal-live.mjs --live --source $source --work .local/portal-live-cordon-garbage --travel-only l02_garbage

# Cold-start every supported worker level
node harness/portal-live.mjs --live --source $source --work .local/portal-live-startup --startup-only

# Full 54-leg native tour
node harness/portal-live.mjs --live --source $source --work .local/portal-live-tour --travel-only
```

Omit both mode flags to run the cold-start checks followed by the full tour. `--timeout-ms` sets the bounded wait per startup or arrival. It defaults to 90000 and accepts 5000 through 180000. Use `--audit`, `--portal-dir`, `--surface-root`, and `--remaining-root` to select equivalent local artifacts. The two geometry roots must contain the batch manifests and extracted pairs. The harness checks graph identity and geometry hashes before using a map's validator.

### What counts as a pass

- **Cold starts.** The existing worker API supports 21 registered surface levels. Each fresh start must show a living native actor on the assigned map and advancing production population frames with living entities. The additional 13 maps are listed as unavailable for cold start under the current registry. The tour exercises the other reachable maps as native arrivals.
- **Native travel.** One Cordon worker uses stock `change_level_now` with an audited changer's arrival coordinates, heading and vertex IDs. A request is tagged and acknowledged once across Lua reloads. Each leg must observe its actual destination in the same worker PID. The actor's game vertex must identify the loaded map and its ID must match the native ALife actor. The harness reports the first incomplete leg and stops if the actor lands on the wrong map.
- **Arrival settling.** The last three observed actor samples must advance, stay within 4 m horizontally and 2 m vertically of the authored arrival, and move at most 15 cm between samples. The last pose must be in bounds and admit a 25 cm cardinal step in the current static movement validator. These are smoke-test tolerances. The report records actor and vertex IDs, the observed pose, elapsed time, nearby graph evidence and clear steps.
- **Shutdown.** The worker normally quits through stock commands and must exit with code zero and release its lock. The tagged quit mailbox can request native quit from an away level where the standard assigned-map mailbox is inactive. If the game stalls, the existing worker stop routine bounds cleanup and the harness records unclean exit. Ctrl+C cancels the remaining run and invokes the same cleanup.

The report is `report.json` in the selected work folder. The probe requests the native engine transition directly from a living actor. This exercises load, autosave and reconnect in a single native world. Exact source trigger contact, route discovery and quest gates, multiplayer travel authority, actor-volume collision, and handoff between independent saved worker worlds need separate verification.

## Independent cold starts

A separate Windows DX11 run using --startup-only passed 21 of 21 fresh map starts. Readiness took 17.92–27.93 seconds, with 8–69 living entities in the observed frames. All 21 landing points accepted all four static cardinal steps and all workers exited with code zero. These were private disposable instances. The result does not certify quest access, travel between concurrent maps, or joining with a second PC.

## Reference comparison and evidence

- CoP PvP's `game_sv_mp::CheckPlayerMapName` checks the shared match map. `ReconnectPlayer` sends `M_CHANGE_LEVEL_GAME` and `CLevel::ClientReceive` reconnects. This supplies a map/reconnect boundary for a single match. [CoP server](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L416-L443) · [CoP client](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L364)
- xrRazom's `xrr_level_handle_peer_request` validates host transition state and GVID bounds before dispatch. `on_host_level_change` sends `LOAD_LEVEL`, tears down the old host level and clears peer readiness. The peer stages the landing through VM reload and ends its previous replica world. One host level transitions for the connected group. [xrRazom host](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L684-L706) · [xrRazom peer](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L625-L648)
- Monolith's `CLevelChanger::feel_touch_new` sends native GVID, LVID, position and angles to `CALifeUpdateManager::change_level`, which applies them to the single native actor for the level save. The harness uses the stock Anomaly `_g.script::change_level_now` wrapper, as the [native squad travel harness](squad-world.md#native-actor-travel) does. The ZoneM worker cold-start registry and production portal authority remain in their existing paths. [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121) · [Monolith level save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175)

The default and ordered plans ran offline against all 34 pinned maps. The tests cover directed planning, unsupported map status, mailbox validation, arrival stability and the actual Lua probe with mocked stock APIs, including one-shot dispatch through a VM reload and quit from an away level. The Windows travel-only run completed 54 directed legs in one native process and visited 33 distinct maps, returning to Cordon. All 54 arrivals settled with four accepted short steps and rejected the control from another level. The slowest measured leg took 9.722 seconds. The worker exited with code zero and released its lock. No bootstrap frame was observed. This exercises the native level load and authored destination, bypassing source trigger contact and quest logic. It does not certify all 124 edges or separate active workers.

```powershell
node --test test/portal-live.test.mjs test/portal-batch.test.mjs test/portal-coverage.test.mjs
```

For each follow-up, trace the original CoP server and client, xrRazom host and peer, and pinned Monolith alongside the current ZoneM path using the [reference guide](references.md). Run targeted harness checks before changing roadmap status. Record native evidence and remaining limits, and keep stock assets, logs and private saves out of Git.
