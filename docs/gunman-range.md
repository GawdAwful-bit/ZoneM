# Native gunman aim and return fire by distance

Run on Windows with Node 24+, the pinned DX11 worker, `dedicated/WorkerWindow.exe`, and the matching stock Cordon `level.ai`, `level.cform` and `all.spawn`. Supply a stopped disposable worker as the game source and a stopped disposable worker with a committed Cordon save and its Marshal companion as the checkpoint. Use a fresh output directory with an existing parent, ideally on the same drive as the source so provisioning can link the large archives. The source and checkpoint can be the same stopped worker.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/gunman-range.mjs --live --source 'E:\ZoneM-Test\StoppedWorker' --checkpoint 'E:\ZoneM-Test\CordonCheckpoint' --root 'E:\ZoneM-Test\GunmanRanges01' --geometry 'E:\ZoneM-Test\Stock\levels\l01_escape' --spawn 'E:\ZoneM-Test\Stock\spawns\all.spawn' --distances 12,30,55 --seconds 24
```

For a camera-distance comparison, repeat with a fresh `--root`, `--peer-vision` and `--camera-min 100`. The second flag requires positive evidence while the gunman is at least 100 metres from the worker camera. Start with a checkpoint that has a good candidate that far from the worker actor. Add `--npc <engine-id>` from the committed population to pin a known gunman, or `--section sim_default_military_0` to select that stock section. By default the planner looks for ordinary bandits. Two to four distances from 6 to 85 metres are supported, in ascending order with at least six metres between them. Observation lasts 10 to 60 seconds per distance.

Each lane starts one isolated worker from a verified copy of the same checkpoint. The first worker selects a high-HP, drawn-weapon NPC that is stable across successive frames and currently has no enemy. It finds stock graph nodes at all distances along one forward bearing with clear reciprocal torso rays. Later workers require the same saved lifetime ID near its original location with the lane still in range and clear. Only the production connector's stationary player proxy is added. The probe supplies no shots, changes no NPC settings, and never moves the stock gunman. Workers start and stop in sequence. The readonly observer samples at 5 Hz and retains the most recent 32 projectiles in the mailbox. Each trial caps the reported projectile and strike arrays at 512 entries.

## Reading the result

`gunman-range.json` records the checkpoint fingerprints, lane positions, enrolled gunman and proxy, selection and visibility samples, actual projectile angles, camera distance, and native strikes delivered by the production connector. The CLI exits nonzero when any requested lane lacks qualifying evidence. Failed lane reports retain the observations that were available.

A passing lane requires a projectile emitted by the enrolled gunman while it selected the probe. The projectile must be within 5 degrees of the proxy torso and within the tested distance band. A type-1 strike from that gunman must also reach the probe with fresh in-band distance evidence in the nearby observation window. The distance band is the requested distance ± max(2 m, 12%). If set, the camera floor applies to both observations. The streams do not share a projectile ID, so the result establishes contemporaneous native aim and routed damage. The hidden worker deliberately suppresses damage to its disposable proxy. Real client HP and strike acknowledgement require the rendered playtest.

- **No in-range samples** can mean the gunman moved out of the band or the proxy or native observer never became ready. Check the proxy status and the shot-distance trace. Keep the checkpoint and geometry identical when repeating a lane.
- **Target never selected** calls for inspecting stock visibility, relation and cover. A weapon draw or rotation alone cannot establish target acquisition.
- **Selected without a projectile** points to the native firing decision or scheduling. Compare the worker-camera distance and selected samples before changing any gameplay. Monolith's firing decision includes `pick_distance()`, height separation and recent visibility.
- **Aimed without a routed hit** isolates a different boundary. Check for bullet spread or cover first, then the proxy capture and connector revision logs. The worker camera can relocate under the default production path after a proxy becomes an enemy. The camera-floor run separates evidence collected before and after that relocation.

Fresh restores limit learned aggression and patrol carry-over between lanes. The stock scheduler and AI timing can still produce different outcomes from the same checkpoint. This passive probe leaves any player-provoked retaliation check to the existing rendered playtest. [Native duel and rendered follow-up](active-objects.md).

## Reference paths

- CoP PvP's `CWeaponMagazined::state_Fire` calls `FireTrace` after `OnShot`, while `GE_HIT` reaches the delayed match event queue. The probe measures a native projectile separately from a routed hit. [CoP weapon loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponMagazined.cpp#L509) and [CoP hit dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L131).
- xrRazom's `xrr_relay_npc_hit_to_peer` maps the host proxy to its peer and sends the real attacker and hit. `xrr_handle_npc_hit_peer` applies the event to the player's actor. ZoneM's matching boundary is the production `defend` stream keyed to the proxy, so the probe credits only the enrolled attacker and records foreign strikes separately. [xrRazom send](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L485) and [xrRazom receive](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L330).
- Pinned Monolith publishes native bullet position, direction, owner and weapon to `CBulletOnInit`. `CAI_Stalker::fire_make_sense` weighs range, height and current or remembered enemy visibility. The native observer uses the bullet callback and samples selection and visibility without modifying either. ZoneM `target_step`, `focus_combat` and the targeted hit capture in `zonem_targets.script` remain in the normal path. [Monolith bullet construction](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_Bullet_Manager.cpp#L278) and [Monolith firing decision](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ai/stalker/ai_stalker_fire.cpp#L934).

```powershell
node --test --test-concurrency=1 test/gunman-range.test.mjs test/native-duel.test.mjs test/host-combat.test.mjs
```

The offline cases exercise common-bearing planning, stock Lua bullet attribution, parsing, and rejection of near charges, foreign strikes, stale range samples and misleading camera-close evidence.

## January 1 native measurements

Six DX11 runs used the same saved `sim_default_bandit_0` and 24 seconds per lane. The second series enabled `--peer-vision --camera-min 100` with the camera over 320 metres away. Each series reloaded the checkpoint for every lane. The server's ordinary proxy stood still. The gunman and squadmates were free to move.

| Worker mode | Start distance | Selected samples in range | Shots from tracked gunman | Aimed in range | Matching hits in range |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 12 m | 0 | 0 | 0 | 0 |
| Default | 30 m | 74 | 15 | 5 | 0 |
| Default | 55 m | 0 | 0 | 0 | 0 |
| Peer vision | 12 m | 24 | 11 | 0 | 0 |
| Peer vision | 30 m | 84 | 29 | 11 | 0 |
| Peer vision | 55 m | 56 | 18 | 8 | 3 |

Only the last trial passed the distance and shooter checks. At 12 m with peer vision the tracked bandit closed the gap and landed eight hits outside the qualifying window. The proxy took 41 hits in total from three sources. At 30 m the proxy received two shots from a different bandit. The harness rejected both for the selected shooter. One default trial moved the worker camera near the engagement. Repeated controlled trials are needed to separate scheduling effects from ordinary stock movement and accuracy. Keep the original distance and shooter checks.

## Controlled repeats

The `.local/gun237` report shows the enrolled bandit did select the proxy in all three peer-vision lanes. At 12 m its projectiles while tracking the proxy came from 8.8–9.3 m, below the 10 m lower bound. At 30 m it fired 29 projectiles but both recorded strikes came from a different bandit. At 55 m three routed strikes came from the enrolled bandit. The startup proxy samples recorded `light: false` in all three lanes. Their native logs contain the peer-schedule marker, then the steady-state renderer marker, then the light-sampling marker. In pinned ZoneM worker code, `ZoneMUpdatePeerLight` declines sampling while the engine is precaching. The first proxy-ready sample is therefore insufficient to prove the requested scheduler and illumination are ready. The archive cannot attribute the default runs' non-engagement or the 30 m misses to scheduling alone. [Worker sampling gate](../native/worker-mode.mjs#L215).

Run the controlled matrix with the same stopped checkpoint and a fresh root. The example pins the engine ID from the archived run. It expects the compatible worker build, stock paths and saved Cordon identity described above.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/gunman-range.mjs --live --controlled --repeat 2 --source 'E:\ZoneM-Test\StoppedWorker' --checkpoint 'E:\ZoneM-Test\CordonCheckpoint' --root 'E:\ZoneM-Test\GunmanControlled01' --geometry 'E:\ZoneM-Test\Stock\levels\l01_escape' --spawn 'E:\ZoneM-Test\Stock\spawns\all.spawn' --npc 25006 --distances 12,30,55 --seconds 24 --peer-vision --camera-min 100
```

For the stock scheduler comparison, run the same command with a fresh `--root` and omit `--peer-vision`. For a separate full-active update-list comparison, use a third root and replace `--peer-vision` with `--active-objects`. Keep the requested scope, including any camera floor, fixed when comparing. The full-active flag changes the worker's object update list. It does not enable peer-relative AI scheduling or peer illumination. A native log marker must confirm the requested mode. Earlier full-active trials showed mixed results, so treat it as a diagnostic control. [Existing active-object comparisons](active-objects.md).

Controlled mode interleaves one to three cold repeats across the requested lanes. A lane must re-enroll the saved gunman with its original drawn weapon and a clear line before publishing the fixed proxy pose. Before starting the scoring window it waits for two distinct native samples with advancing stock NPC binder updates. Peer mode also requires the production proxy's live light marker. The warmup is bounded by the existing 13-second readiness window. Its projectiles and strikes stay outside the scoring window, with the warmup frames and discarded strike count in the report. Readiness depends on update progress and requested light, independently of target selection and hit outcome. The same aim, distance, source and routed-strike gates apply to every repeat. All workers run in sequence. Controlled mode neither relocates the proxy after setup nor alters stock AI, weather, clock, stance or weapons.

The stock `xr_motivator` emits `npc_on_update` after the binder's scheme and state-manager work. The binder can also return before that callback. Treat missing binder ticks as inconclusive about lower-level C++ scheduling. The report also captures hostility, remembered contact, selected enemy, native `npc_on_weapon_shot_start` and actual bullets. A relation or memory value of `-1` means the diagnostic API was unavailable. A stock update with an unselected proxy points toward perception or relation. Selection and active binder ticks without shot starts puts the native fire decision in scope. Shot starts without bullet evidence and aimed bullets without routed receipts are different failure boundaries. [Monolith stock schedule](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L329) and [native shot-start hook](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ai/stalker/ai_stalker_fire.cpp#L981).

CoP couples its full active list to match mode and still traces actual weapon projectiles. xrRazom derives scheduling distance from the nearest host or peer view and classifies crow candidates by that view. The controlled comparison reuses ZoneM's existing worker flags so it can contrast stock, full-active and peer-relative scheduling without borrowing code or changing gameplay. [CoP update-list selection](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level.cpp#L592) and [xrRazom nearest-view scheduling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp#L64).

The focused tests cover repeat order, readiness without combat evidence, worker flag isolation and the read-only Lua diagnostic callbacks. All six focused tests passed.

### Controlled DX11 results

Two peer-vision passes used the same saved NPC, fixed target per lane and 24 seconds per engagement. All six isolated worker boots confirmed the requested scheduling flags. Each started scoring after 1.09 to 1.21 seconds. The selected bandit updated, selected the intended target and fired in every lane.

| Repeat | Starting range | Shots observed | Aimed in range | All hits on proxy | Qualifying hits from this gunman |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 12 m | 41 | 5 | 67 | 0 |
| 1 | 30 m | 10 | 3 | 2 | 0 |
| 1 | 55 m | 5 | 4 | 1 | 0 |
| 2 | 12 m | 11 | 5 | 35 | 4 |
| 2 | 30 m | 26 | 1 | 5 | 0 |
| 2 | 55 m | 10 | 9 | 4 | 0 |

In the first 12 m encounter the tracked NPC hit ten times from beyond 14 m. At the longer distances all hits came from other sources. The five-degree aim check is deliberately broad. Meeting it cannot establish a hit. These runs narrow the investigation to projectile trajectories, timing and hit attribution for this profile. They do not establish that stock misses should become hits. Preserve the stock fire and damage rules. Only one encounter qualified, so the batch failed.

### Target-plane and native impact diagnostics

Rerun the controlled command with a fresh `--root` on the same checkpoint and worker build. The diagnostics are recorded automatically. The `.local/gun268` run established native aim in all six encounters and qualifying routed damage in only one. Its older report has no launch vectors or native impact IDs, so it cannot distinguish horizontal spread, vertical aim, range changes, and failures after contact. Both older sample formats still parse without those fields.

Each `bullets[].launch` records the actual Monolith bullet-init start, direction and initial speed when available, plus the proxy's engine root position from that same callback. The engine samples the bullet after `FireBullet` applies dispersion. The probe also reads the proxy's cached `bip01_spine2` position when the native binding has a valid bone and a plausible point relative to the root. It does not force a bone update. A missing speed is `null`, and a missing spine sample leaves the body-relative fields absent. [Monolith dispersion and launch](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ShootingObject.cpp#L484) and [init payload](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_Bullet_Manager.cpp#L283).

`bullets[].targetPlane` extends the initial direction as a straight line to a vertical plane through the native proxy root. The plane's normal is the horizontal bearing from the projectile start to the proxy. `horizontalOffsetM` measures signed lateral offset from the root, positive to the right when facing the target, and `heightAboveRootM` measures vertical height. When a native spine point is present, `horizontalFromBodyM` and `heightFromBodyM` report both axes relative to it. Backward or parallel directions have no projection. `aimDiagnostics` summarizes selected projectiles in the original range and camera bands independently of the five-degree gate. These are geometric readbacks. They exclude gravity, ricochets, penetration, cover and collision shapes, and never determine a hit or a miss or affect the existing pass criteria.

The pinned engine calls `_G.CBulletOnImpact` for committed collision events before `DynamicObjectHit`. Its table carries the original bullet ID, parent, weapon, and dynamic target ID. The older stock `bullet_on_hit` dispatcher in Anomaly exposes the struck object and weapon ID but omits the bullet ID. The disposable observer chains the native impact callback, calls the existing hook with its original arguments, and retains only events from the enrolled gunman to the exact proxy. It joins launch and impact by projectile and weapon IDs. This is native collision evidence before damage or routing. The engine can report the current bullet position in place of a zero-component contact coordinate. `impactHook` indicates that the observer is still installed. A lane with no recorded proxy impact cannot distinguish missing callbacks from absent contacts on an unverified build. [Pinned native impact event](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_Bullet_Manager.cpp#L1259) and [legacy hit callback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_bullet_manager_firetrace.cpp#L374).

`aimDiagnostics.matches` lists exact launch-to-impact pairs and any nearby routed strike sequences from that shooter. The production route contains no projectile ID, so the final association is temporal and may list several nearby strikes. CoP similarly separates the dynamic bullet event from its damage event. xrRazom relays a hit for a specific proxy and attacker without a projectile ID. ZoneM keeps its current routed type-1 strike gate. Missing or plentiful impact diagnostics cannot change the run's outcome. [CoP dynamic collision](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_bullet_manager_firetrace.cpp#L246) and [xrRazom proxy hit relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L485).

A January 1 controlled DX11 pass observed the installed impact callback in all 351 sampled frames across three distances. At 12 m it matched two collision events to two native launches, with two attributed routed strikes and four qualifying aimed shots. At 30 m the seven selected in-range launches all projected at least 1.05 m to the same side of the target plane. Three met the five-degree aim threshold, but there were zero impacts or routed hits from the shooter. At 55 m the bandit failed to select the target in the distance window. Only the first lane passed. Straight-line projection excludes gravity and collision, so it is a diagnostic only. The offline fixtures cover projection sign and height, unavailable speed, earlier sample format, callback preservation and attribution. They cannot establish that a particular live impact will reach the connector.
