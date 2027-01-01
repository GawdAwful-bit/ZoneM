# Prepare an ordinary Stalker trade checkpoint

This opt-in harness starts a fresh disposable Anomaly DX11 worker through the stock character-creation menu. It selects Stalker on difficulty 1 and economy 1, unchecks open-all-routes, and buys the SVT-40 and BM16 with the menu's 1,000 loadout points. Stock story mode offers one Stalker starting location, Rookie Village. The default random-location choice resolves to Rookie Village through the original menu handler.

The worker checks for 1,000 RU and exactly one of each starter firearm, including the mandatory PM. It records their native item IDs and stock 75–85% condition before arming travel. The existing [portal driver](portal-gated-drive.md) checks the two default Cordon–Marsh crossings in order using `esc_space_restrictor_to_marsh_1` and `mar_space_restrictor_to_escape_1`. Its disposable approach placement leaves the actor outside each trigger. Key movement makes contact and stock callbacks perform both crossings. The route driver requires matching trigger, transition and discovery evidence plus a settled arrival for the same actor on both legs.

After returning to Cordon, the sidecar checks that Marsh is discovered and the paid Marsh–Agroprom route is still undiscovered. It places the actor once on a verified bunker nav vertex within 3 m of Sidorovich. The actor must settle on foot with no dialogue or trade UI open. Normal inventory operations move the three weapons to the rucksack. The sidecar checks their original IDs, condition and cash again, then invokes the native save command. The harness requires both the `.scop` and `.scoc`, fingerprints them into a checkpoint manifest and reports whether the worker exited cleanly.

## Run against an archived stock Game directory

The private menu trial requires the same `dedicated/WorkerWindow.exe` used by other hidden tests. CoP, xrRazom and Monolith each include explicit Win32 window handling. This bootstrap enters the game through the menu and launches outside the usual worker starter. It binds the existing background helper to the new PID and full executable path. If the helper fails the trial aborts through its normal cleanup path.

Run from `E:\ZoneM` with `.local/unpacker`, `.local/mapdata8` and `.local/portal-batch/combined-coverage.json` available. The first command reads the pinned extracts and prints the plan. The opt-in command uses a new work directory under `.local`. It expects unmodified stock creation and route assets in the archived Game source. Ctrl+C requests shutdown of the disposable worker.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/portal-trade-start.mjs
$source = 'E:/Test/DisposableZoneM/Game'
$work = 'E:/ZoneM/.local/portal-trade-start-cordon'
node harness/portal-trade-start.mjs --live --source $source --work $work
$trial = Get-Content -Raw "$work/report.json" | ConvertFrom-Json
if ($trial.ok) { $trial.checkpoint.save } else { $trial }
```

Use `checkpoint.save` as the `--save` input to the stock trade harness after its Sidorovich lookup is aligned with the pinned spawn. The pinned `all.spawn` object 15335 has story ID `esc_m_trader`. `esc_2_12_stalker_trader` is its character profile and the current lookup key in `portal-earn.script` and `portal-purchase.script`. Both consumers need to resolve `esc_m_trader` for this stock profile. The save contains the starting 1,000 RU. The offline 6,690–8,286 RU estimate includes selling the three guns and starting cash. A stock trade quote determines whether the 8,000 RU fare is reachable. [Trade and fare check](portal-earn.md)

## Reference comparison

- CoP PvP opens the original UI through `CMainMenu::Activate`. In the match path, `CLevelChanger::feel_touch_new` sends `M_CHANGE_LEVEL`, `xrServer::OnMessage` delegates to the active game mode, and `CLevel::OnMessage` handles the server's reconnect command. That reference uses a single active match and has no Anomaly character budget or persistent stock merchant checkpoint. [CoP menu](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/MainMenu.cpp#L170) · [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L112) · [CoP server dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L536) · [CoP reconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L297)
- xrRazom `try_start_game` uses native `StartGame` with a launch latch and auto-rejoin suppression. Its change-level path validates peer requests and resolves the transition through the shared host actor and active map. This rehearsal uses the native start and contact paths in one private actor process. It has no peer admission or production travel. [xrRazom join](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L699) · [xrRazom level changes](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L1153)
- Pinned Monolith exposes `CMainMenu::Activate`, `CLevelChanger::feel_touch_new`, inventory `iterate_ruck` and `move_to_ruck`, and `valid_saved_game`. The harness strips the private ZoneM `prepareGame` start arguments and temporary character defaults so stock `main_menu:OnButton_new_game`, `UINewGame:OnFaction_stalker`, `On_CC_Mouse1` and `OnStartGame` supply the choices and starting state. `itms_manager.new_game_equippment` applies the initial weapon condition. [Monolith menu](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/MainMenu.cpp#L177) · [Monolith changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121) · [Monolith rucksack bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_script3.cpp#L326) · [Monolith save validation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/saved_game_wrapper_script.cpp#L34) · [ZoneM bootstrap](../launcher/controller.mjs#L308)
- The pinned stock `all.spawn` registers the bunker entrance as `sidor_door_zone_in_mlr`. Cordon `level.ai` links its vertex 13978 to vertex 14374 on the bunker floor, about 2.17 m from the stock seller position. The sidecar checks both native vertex positions and requires the living, talk-enabled NPC within reach. The seller's own serialized level vertex is far from the bunker position and is unsuitable for actor placement. [Checkpoint sidecar](../harness/portal-trade-start.script)

## Verification

```powershell
node --test --test-concurrency=1 test/portal-trade-start.test.mjs test/portal-gated-drive.test.mjs test/portal-earn.test.mjs test/portal-purchase.test.mjs
```

The focused checks compile the appended Lua menu, exercise its callbacks with controlled menu state, check the stock route plan and nav edge from local extracts, and test the actor and save receipts with missing-progress and missing-save-companion cases. Native DX11 menu dispatch, live Sidorovich availability at the bunker, and reload of the resulting save still need an opt-in native run.
