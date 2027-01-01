# Default-discovered native portal contact batch

This is an operator-led batch over one disposable native game. The player walks into each stock restrictor and accepts the ordinary confirmation. The harness watches the ordered trace and records a result for every planned direction. It issues no player moves, placement commands, transition requests, quest changes or discovery changes. It does not start or stop the game.

## Short Darkscape rehearsal

Stage a new run from the checkout. The stock default uses four pinned gate files and the existing [combined geometry audit](portal-batch.md). It does not open game archives or a Game directory.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$work = '.local/portal-gated-darkscape'
node harness/portal-gated-batch.mjs stage --work $work --route esc_space_restrictor_to_darkscape_1 --route ds_space_restrictor_to_escape
```

With the disposable game closed, set `$game` to that verified copy. Copy only the generated sidecar and prepare the local trace directory. Use a fresh game copy and a new work directory for each rehearsal.

```powershell
$game = 'E:/Test/DisposableZoneM/Game'
$name = 'zonem_portal_gated_batch.script'
$sidecar = Join-Path $game "gamedata/scripts/$name"
if (Test-Path -LiteralPath $sidecar) { throw 'The disposable copy already has a gated-route probe' }
Copy-Item -LiteralPath "$work/gamedata/scripts/$name" -Destination $sidecar
$traceDir = Join-Path $game 'appdata/zonem'
New-Item -ItemType Directory -Force -Path $traceDir | Out-Null
$tag = (Get-Content -Raw "$work/plan.json" | ConvertFrom-Json).tag
$trace = Join-Path $traceDir "portal-gated-$tag.txt"
node harness/portal-gated-batch.mjs watch --manifest "$work/plan.json" --trace $trace --report "$work/report.json"
```

In a separate terminal or the normal local game launcher, open the disposable native game. Use the ordinary Cordon actor and stock setup. Keep open-all-routes disabled. Walk to the current prompt printed by `watch` and choose **Yes** in the stock dialog. Wait for the monitor to print the next direction before approaching another prompt. The watcher stops at the first missing prerequisite, unexpected map or route, or timeout. Close the game through its ordinary exit command after the run. The watcher has no control over an already-dispatched engine transition.

To inspect the full itinerary without staging or launching a game, run `node harness/portal-gated-batch.mjs plan`. Omit both `--route` arguments from `stage` for the full batch. Repeated `--route ID` arguments select ordered targets and the planner supplies verified connecting edges and a return to the starting map. `--start LEVEL` selects another existing stock starting map. It changes the expected initial observation without configuring a spawn. `--timeout-ms` sets the maximum wait per leg, with a 20-minute default. Run `verify` with the same manifest and trace and a new report path to replay completed or partial evidence offline.

## Evidence and gaps

- The planner uses directions declared in the stock `general` discovery table, an enabled waypoint-based LTX section, production catalogue lookup, static geometry evidence, and a unique enabled silent native destination. All 31 geometry-backed default directions had `scripts\sr_teleport_logic.ltx` on their source restrictor in the pinned `all.spawn` inspection. The native probe checks that binding again from the live object.
- On each leg, the stock effect must identify the expected restrictor and confirmation mode. The sidecar checks the live source configuration, expected patrol point, and uniquely named enabled native changer. It delegates to stock `scan_route` and records the stock return value. An existing discovery flag or open-all state cannot stand in for a passing default discovery call.
- After stock confirmation, the observer captures the native packet's destination, vertices and heading and restores the read cursor before invoking the original handler. The verifier checks the sampled approach, proximity to the authored handoff at dispatch, and three advancing samples near the destination from the same native actor. Results retain the last passed legs and the first failure, and mark later legs `not-run`.
- The default Cordon itinerary has 32 legs and 28 new target directions. It treats the already sampled pair-1 Cordon–Garbage contact directions as connectors. The three unsupported scripted directions are `pol_space_restrictor_to_val_1`, `tc_space_restrictor_to_darkvalley`, and `val_space_restrictor_to_pole_1`. `val_space_restrictor_to_tc` has a verified outward edge but lacks a verified default-discovered return to Cordon, so it stays outside the round trip. [Existing contact evidence](portal-contact.md) · [Catalogue gaps](portal-coverage.md)

The offline plan and CLI replay passed for Cordon → Darkscape → Cordon. The replay used synthetic samples at the actual stock coordinates. Focused tests cover unsafe or ambiguous eligibility, wrong stock gate and packet data, incomplete routes, stage exclusivity, and the Lua observer's use of the stock callbacks. The native run remains pending. This one-actor batch covers stock trigger contact and native travel. Quest-gated routes, independent workers, and paired multiplayer still require their own tests. [Paired route rehearsal](paired-route.md)

```powershell
node --test --test-concurrency=1 test/portal-gated-batch.test.mjs test/portal-contact.test.mjs
```

## Reference comparison

- CoP's `CLevelChanger::feel_touch_new` issues the native destination from the contacted shape, the match server handles `M_CHANGE_LEVEL`, and `CLevel::ClientReceive` reconnects. The batch verifies the same kind of authored destination in one native world. [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L112) · [Server handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L536) · [Client handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L297)
- xrRazom intercepts the packet, suppresses peer changer contact while the loading hold is active, and clears peer readiness when the host changes levels. ZoneM's multiplayer production workers continue to use their existing separate routing. [Peer interception](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L220-L256) · [Host teardown](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L687-L704)
- Pinned Monolith schedules the actual shape contact and calls the stock Lua before-change observer from `CALifeUpdateManager::change_level`. Stock Anomaly invokes `sr_teleport` on actor entry, calls `scan_route` in its UI, and uses a patrol waypoint after acceptance. The batch observes those stock paths. In CoP, xrRazom and Monolith the Lua `r_vec3` binding returns its result with `pure_out_value`. The native Cordon/Garbage run previously exposed the difference between this binding and in-place mock vectors. [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L107-L145) · [Before-change hook](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175-L185) · [Packet binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/script_net_packet_script.cpp#L96-L99)

For each follow-up, recheck the CoP server and client, xrRazom host and peer, and pinned Monolith against the current ZoneM path. Run the focused regression and record live evidence and remaining limits before changing roadmap status. Keep disposable installations, traces and game data out of Git. [Reference guide](references.md)
