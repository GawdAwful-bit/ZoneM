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
