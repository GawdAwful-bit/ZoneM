# Autonomous stock portal travel

By default the opt-in harness drives `esc_space_restrictor_to_darkscape_1` and `ds_space_restrictor_to_escape` in one disposable native worker. Each leg begins with one source-side placement outside the live restrictor, on a short approach selected from the native navigation graph. The actor settles there, turns and walks into the restrictor using the bound forward key. The driver sends Enter only after the expected stock dialog appears and stock default discovery succeeds. The return is armed after the independent observer proves the outward arrival.

## Run the rehearsal

Run from `E:\ZoneM`. The first command after setting the temporary directory prints the plan offline. Set `$source` to a verified disposable copy of the compatible DX11 `Game` directory. Live mode provisions a fresh worker with local appdata in a new E: work folder. Use a new work path for each run. The source and work folders must be separate.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/portal-gated-drive.mjs
$source = 'E:/Test/DisposableZoneM/Game'
$work = 'E:/ZoneM/.local/portal-gated-drive-darkscape'
node harness/portal-gated-drive.mjs --live --source $source --work $work
Get-Content -Raw "$work/report.json"
```

To drive the full 32-leg default-discovery plan, add `--batch`. To focus on specific directions, repeat `--target` with exact stock IDs. The planner supplies audited approach and return legs from Cordon. Each live run needs a fresh work directory. For example, the following drives both directions of the second Cordon–Garbage entrance.

```powershell
node harness/portal-gated-drive.mjs --live --source $source --work "$work-garbage-2" --target esc_space_restrictor_to_garbage_2 --target gar_space_restrictor_to_escape_2
```

The driver stops at the first failed prerequisite or observer check. The default timeout is 120 seconds per leg. `--timeout-ms` accepts 10000 to 180000. On completion or failure the parent requests worker shutdown and records the exit and lock status. `report.json` contains the driver receipts and independent per-leg results. The full trace is under `worker/appdata/zonem`, and the tagged plan is under `stage`.

## What counts as a pass

- The driver finds the actual source restrictor and named enabled changer. It requires a living actor on foot, no active modal or open-all-routes state, and an eligible default discovery group.
- The expected source restrictor runs `xr_effects.sr_teleport`. At contact, the driver checks the live LTX binding, stock confirmation mode, stock `txr_routes.scan_route` result, the visible stock Yes/No dialog, and the audited handoff waypoint. The saved discovery fallback alone cannot authorize the driver's Enter input.
- The [gated batch observer](portal-gated-batch.md) independently requires sampled approach, the stock confirmation callback, the expected native packet and a settled arrival for the same actor. A key receipt alone cannot pass a leg. The overall run also requires a clean worker exit.

## Reference comparison and evidence

- CoP PvP `xrGame/level_changer.cpp` invokes the local actor's stock contact path and sends `M_CHANGE_LEVEL`. `Level_network_messages.cpp` handles reconnect and load. `ui/UIMessageBoxEx.cpp` dispatches Enter through `OnYesOk`. This gives the native contact, UI and load sequence. [Pinned PvP source](https://github.com/OpenXRay/xray-16/tree/39c7348e42ff94b45c0924d093100af588664268/xrGame)
- xrRazom `src/xrGame/xrRazom/net/xrr_net_level_change.cpp` suppresses peer requests during loading and forwards accepted requests to the host. The host propagates the level change and resets readiness. `src/xrGame/ui/UIMessageBoxEx.cpp` retains Enter handling. This rehearsal uses a single native actor and active level and measures no replicated peer travel. [xrRazom level change](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp)
- Pinned Monolith `level_script.cpp` dispatches `LevelPressAction`, `LevelHoldAction` and `LevelReleaseAction` through normal `IR_OnKeyboard` input. `UIDialogHolder.cpp` delivers input to the top dialog. `script_game_object.cpp` exposes the source restrictor's actual `inside` check. Stock `ui_sr_teleport.script` creates the Yes/No box, registers `OnMsgOk` for its Yes event and schedules the authored handoff. `movement-obstructions.script` supplies the ZoneM forward-input precedent. [Pinned Monolith source](https://github.com/themrdemonized/xray-monolith/tree/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame) · [Reference guide](references.md)

The dry plan resolves both exact stock directions. Focused tests exercise exterior placement, walking input, passing and rejected confirmation, saved discovery fallback, missing modal, wrong waypoint and return authorization. The first native trial exposed the modal binding under `game.top_input_receiver` in Monolith and xrRazom's `level_script.cpp`. CoP checks the same receiver through `CurrentGameUI()` in `Level_input.cpp`. Movement remains under `level`. A failed driver callback now retains its error locally.

## January 1 native runs

The short Cordon–Darkscape run passed both directions, including the keyboard confirmations, native arrivals and clean shutdown. Extending the tour exposed a diagonal approach at Pole, a gap at the center of a Marsh trigger and a roughly four-metre offset to navigable ground at the second Cordon–Garbage entrance. The driver now searches interior graph cells at multiple bearings and requires an exterior approach with consecutive floor samples. It never changes the stock trigger.

The first six legs passed together in a run that then stopped at the second Cordon–Garbage entrance. With the wider interior search a fresh six-leg run passed both directions of that entrance, Cordon–Darkscape and Darkscape–Dark Valley. All three workers exited cleanly and released their locks.

The Dark Valley return initially landed on the silent changer before reaching the prompt. The driver now checks separation from the handoff. The second Agroprom approach required a wider vertical search. At the Garbage exit to Bar a valid prompt was more than 12 metres from its trigger origin due to the height of the restrictor. The observer now records its live origin after checking the actor with `inside()` when the stock prompt appears. Distant contacts require the timestamp of the prompt and the audited trigger origin within 5 cm. Older traces without the extra evidence still enforce the earlier distance limit. Packet destination, enabled changer, position, waypoint, movement and arrival checks remain in force.

The complete `--batch` run at cfbf9c0 passed 32 consecutive stock crossings on Windows DX11. The same actor traveled across 11 maps with 28 target directions and four connecting legs in 334.953 seconds including initial loading. The worker returned to Cordon, exited with code zero and released its lock. These are single-worker gate tests. They do not enable additional maps on a running multiplayer server.

```powershell
node --test --test-concurrency=1 test/portal-gated-drive.test.mjs test/portal-gated-batch.test.mjs test/portal-contact.test.mjs
```
