# Experimental host combat

Enable `npcCombat=true` on disposable simulation workers for combat testing. The setting defaults to false. The private host gives up to eight active players per zone by default (see [experimental target capacity](target-capacity.md) for the 1–32 setting) a temporary native stalker target omitted from the published population. It suppresses autonomous movement and combat, strips tracked equipment, and disables ordinary interaction. These targets use the worker actor's community. Native Anomaly enemies still choose their own targets, evaluate visibility and relations, and decide when to attack. The stand-ins can influence AI and scripted state.

The server gives each active connection a random target handle, scoped to its current worker. The host accepts only recent position snapshots, retires departed targets, attributes incoming hits to the struck handle, and reports the raw native power and direction. The server routes matching pending hits only to that session. The receiving game submits each event once using its own actor as the local source placeholder and a torso bone, leaving local armor, wounds and health callbacks in effect. A native attacker ID is meaningful only on the host. It cannot identify the same object on a client. Client armor and resulting health are still client-resolved. The Lua hit path cannot preserve bullet penetration or reconstruct precise bone hits, and the placeholder changes killer attribution.

## Target handoff and suppression

A target is ready when its registered server entity and matching live game object are online and within placement tolerance. A pose that loses its navigation vertex retires the old proxy. The same handle can acquire a replacement after the old entity and binder settle. A failed refresh retires that proxy while the other targets continue. A different native object at a reused engine ID keeps its own callbacks and position.

The target manager vetoes native damage to its own proxies. It queues eligible hits for the struck handle in callback order, including multiple independent stalker or mutant hits in one update. The pinned native stalker and mutant class checks supplement the stock Lua CLSID table. The worker actor, its proxies, and malformed hits are excluded as attack sources. Ordinary NPC damage still uses stock handling.

## Verification

Add `--incoming` to the native [two-client harness](../harness/playtest.mjs). One player approaches a native bandit while the other stays in Rookie Village. The test records the host hit sequence, source, direction, recipient acknowledgement and measured health loss. A Windows DX11 run on 2026-12-30 recorded a close-range strike by the wounded bandit. Exposed health moved from 1 to 0.92560. The distant teammate received no hit.

Use `--ballistic` for the stricter ranged test and `--incoming --mutant` for the creature test. A wandering or passive group can leave the test area. A timeout is a failed run. The [routing test](../test/host-combat.test.mjs) checks stale sessions, wrong levels, duplicate delivery and malformed events.

The [mocked target scenarios](../test/targets.test.mjs) cover separated player positions, interleaved near and distant shooter events, separate mutant sources, handle replacement, off-graph recovery, the eight-target capacity, and two-proxy snapshot cleanup. These scenarios inject native callback payloads. Actual AI acquisition, shot clearance, melee reach and damage require the DX11 tests below.

## Keeping an encounter active

In Cordon several distant bandits could see and select a target while failing to produce a hit. Moving the private actor near a second encounter produced a confirmed native Fort pistol hit. The experimental host now tries to place its private viewpoint on a nearby navigation node when a player shoots or becomes an enemy target. It waits at least 12 seconds between moves. The private actor is excluded from targeting through the stock enemy-evaluation hook. The actor still exists, so world triggers and interference from it remain risks. Multiple distant fights on one map require a native simulation solution.

Run `node harness/native-combat.mjs --game GAME --output NEW_DIR --enemy dog` to exercise real AI with a synthetic moving player and no visual client. The test aims a PM ray at an existing creature and requires an attack from that species. Use `--enemy bandit` to require a ballistic response from a bandit. The game chooses its own population. A Cordon run recorded a wound with 0.35 raw power from a brown dog after another dog in its group was hit. This isolates the host half of the damage path. The paired harness remains necessary to check final damage on a real actor.

The paired `--ballistic --geometry CORDON_FOLDER` test on Windows observed the same wounded bandit fire back, a host projectile hit, and native health falling from 1 to 0.0394 on the exposed actor. Its distant teammate's health remained above 0.35 after a prior revive and that client received no hit reports. The test measures routing and actual health change. It does not establish damage parity with single player.

## Live mutant attack

In a two-client dog-pack run the host registered two melee strikes from different dogs. The targeted player fell from 1.000 to 0.68343 health. The distant teammate remained at roughly 0.35 with a slight recovery and received no strike. This checks recipient routing in one pack, with one exposed player.

## Shutdown and restoration

Run `node harness/native-save.mjs <source-game> <new-worker> --combat` on an isolated copy. The test publishes a synthetic connection near a native stalker, waits for an online stand-in, kills a stock stalker and requests shutdown with the target still active. The worker freezes target creation, removes tracked targets and their items, waits for the engine objects to disappear and releases the callbacks before issuing a save. If cleanup cannot finish, the stop timeout leaves the previous generation in place.

In a local DX11 run the expected dead stalker returned with its original ID after process replacement. The temporary target was absent from the restored population. This is an orderly shutdown check. An engine crash during a fight, residual story changes and conflicts with other mods still need validation.

Live snapshots use the same cleanup gate. They wait for temporary targets, items, and binders to disappear before saving. The worker creates fresh targets from current handles after the save and retains its advancing attack sequence. [Live worker snapshots](worker-saves.md)

## Simultaneous engagements

The paired test accepts `--native --worker <game> --geometry <Cordon geometry> --dual`. Add `--mutant` for two mutant groups or `--ballistic` for two groups of armed stalkers. The default picks one of each. It finds real groups more than 200 metres apart with nearby graph nodes and open sight lines. Only the two disposable character positions change. The harness checks the two participants cannot see the other encounter, watches for hits by native source ID, checks strike type, and requires separate acknowledgments and native health loss. Crossed or duplicated strike IDs fail the test. An empty map or a group that never engages cannot pass it.

In the first mixed run both games connected to the same hidden Cordon worker. A sim_default_bandit_2 caused two ballistic hits to Alpha, reducing health from 1 to 0.16543. The other encounter was over 450 metres away. A dog_weak_bulterier in Bravo's pack caused a melee hit, reducing health from 1 to 0.71937. Each client acknowledged only the strikes from its own encounter. These outcomes depend on the stock population and are evidence for two participants only.

A second live run used --dual --mutant. A dog_normal_red and boar_normal attacked players at separate locations. Both native games acknowledged their own melee events, lost health, and exited cleanly. The capsule audit observed 453 checks with no proposed rejections.

See [the controlled patrol test](active-objects.md) for the checkpoint-based bandit and military comparison. In separate two-bandit trials one run recorded return fire on only one player and one recorded none on either player. Two other worlds had no qualifying pair. These are unresolved cases. The harness now prefers a clear approach in front of an unengaged stalker and can reject a single clustered spawn before launching two clients.

## Remaining live scenarios

- Put two clients at separate same-map encounters, with one close shooter and one distant shooter. Capture the native engine source, struck handle, and client acknowledgement for both in an overlapping interval. Confirm each hit affects its intended actor and that a replacement handle receives no retired proxy hits after reconnect or travel.
- Take a live snapshot with both targets active. Confirm temporary targets and gear are absent on cold restore, while the original running worker reacquires both players and resumes sending increasing hit sequences after the save.

The worker has one private actor viewpoint per map. Native activation distance, patrols, occlusion, and enemy memory can prevent overlapping distant engagements from progressing at the same rate. A single-map worker without portal data still uses the private actor’s game vertex for its initial proxy spawn. Cross-cell placement and targeting in additional supported maps remain live checks.

## Checking native navigation and enemy selection

[Original PvP](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_spawn.cpp#L205-L208) and [pinned Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_spawn.cpp#L234-L238) map level vertices to game vertices through the cross table. [xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_proxy.cpp#L485-L505) places the avatar at a host-checked position and supplies both IDs. Its join path takes the game vertex from the peer. ZoneM derives it from pinned stock all.spawn on servers with portal data, then uses the existing tracked ALife spawn path. Each worker reads only its own level table. No map data is shipped.

The [duel harness](../harness/native-duel.mjs) accepts `--spawn PATH_TO_ALL_SPAWN`. A private diagnostic samples the actor position, both targets' native level and game vertices, and each chosen gunman's online status, enemy selection, native sight query and equipped section. No target keys enter the player feed. The two trials used a common checkpoint without either experimental scheduler.

| Run | Paired samples | Level vertices | Game vertices | Selected own target by sample | Group hits |
| --- | ---: | --- | --- | --- | --- |
| Actor vertex | 135 | 430480 / 121319 | 454 / 454 | 0 / 0 | 0 / 0 |
| Stock cross table | 137 | 430480 / 121319 | 444 / 451 | 47 / 0 | 8 / 0 |

Both chosen NPCs were live throughout the recorded samples. Their sight queries were always false. Hits can come from other gunmen in each group. The native placement correction is verified for these starting positions. Return fire, movement between graph cells, multiple floors and cold restore still require testing.

## Peer scheduling and firearm contacts

The [original bullet path](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ShootingObject.cpp#L510) and [Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ShootingObject.cpp#L555) use firearm damage for bullets. [xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/core/xrr_hit_wire.h#L60-L70) retains the hit type, impulse and armor piercing for host application. ZoneM now checks the host weapon section for firearm damage and uses its impulse. The stock script hit binding has no ammunition-specific armor piercing field. The body still uses a torso approximation.

With peer scheduling enabled and both cross-table IDs verified, the two fixed targets drew 2 and 0 group hits in the first 35-second trial. After the firearm change they drew 3 and 71. These targets never go down. These are counts of native events, not estimates of player survival. The private actor stayed at the same coordinates in both trials. Native acquisition varies across runs.

In a separate paired run **before** the firearm change, the experimental worker logged peer scheduling and passed 92 checks with two real clients. They acknowledged seven and eight strikes and reached 94.5% and 5% health. This result is separate from the downloadable 0.6.1 playtest. After the firearm change, one paired run recorded eight strikes on the first player and one on the second. A second run with the experimental scheduler recorded nine on the first player and none on the second within 35 seconds. Both hostile groups took damage. Starting positions varied, so this is evidence of inconsistent return fire, not a controlled comparison of scheduler modes. The [skeleton update trial](peer-bones.md#isolated-worker-results) also left the issue open.

## Perception during separated firefights

Use the [duel harness](../harness/native-duel.mjs) with a stopped native checkpoint and the verified local 1.5.3 visual memory script. This is a disposable worker experiment.

```powershell
node harness/native-duel.mjs --live --source $game --checkpoint $stoppedWorker --root $newWorker --geometry $cordon --spawn $stockSpawn --peers --sight $stockVisualMemory
```

A private diagnostic records hostility, memory, static chest ray, facing, distance, native sight and enemy selection separately. A clear static ray alone cannot prove visual detection. Two 35-second runs from the same checkpoint yielded 8 and 21 hits, then 34 and 0. The soldier was hostile throughout both. In the second run only nine of 136 samples had a clear ray. A wider initial approach sampled nearby walkable graph cells and multiple heights. Even then, three repeat trials returned 2/0, 5/0 and 2/0. The soldier could move behind cover after startup. Only the disposable targets' starting positions were changed.

The optional `--sight` instrument checks the stock script hash and wraps its visibility callback in the newly provisioned directory. It returns the original result. It does not place an enemy into memory. With `--observe` the first test shot waits until nine seconds instead of 1.5. The ordinary instrumented control and two delayed trials still yielded 9/0, 16/0 and 23/0. The soldier entered the stock visibility formula 19, 26 and 28 times but never reported seeing the proxy. All measured nonzero light inputs on both targets were 0.005623 or 0.011220. These match the engine's lower luminance bound raised to 0.75 and 0.65 respectively.

### Worker lighting experiment

- Original PvP's [visual memory manager](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/visual_memory_manager.cpp#L290) and [xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/visual_memory_manager.cpp#L339) read the render object's luminance. A dedicated PvP match does not exercise Anomaly's full ALife combat. xrRazom retains the host renderer. Its player targeting also checks native sight.
- In [pinned Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/visual_memory_manager.cpp#L339), the getter clamps the base to 0.001 before applying the configured exponent. [LightTrack](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/LightTrack.cpp#L183) initializes its estimate to zero and refreshes it from environment colors, sky, sun, and lights. [Scene dispatch](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/r__dsgraph_render.cpp#L1244) normally services this path.
- Add `--light` to the command above to request the existing calculation on the active worker's own ready target objects. The function looks up the current object for each call, excludes destroyed and unready instances, and never retains a native pointer. The switch requires peer scheduling and `ZONEM_WORKER_PEER_LIGHT=1` in the experimental worker. The harness checks the engine marker. The default build settings stay unchanged. A successful compile alone cannot establish a combat fix.

### Matched daylight trials

Six fresh 35-second Cordon runs used the same experimental DX11 worker built from 358232f, stopped checkpoint, graph, spawn table, stock sight instrumentation, peer scheduling and first test shot at 1.5 seconds. Only the peer light switch changed. Two earlier copies carried an old report from the source and are excluded. The harness now rejects any source containing duel.json before provisioning.

| Light update | First bandit selection (s) | First soldier selection (s) | Routed strikes, bandit / soldier groups |
|---|---|---|---|
| On | 1.078 | 2.405 | 22 / 89 |
| On | 1.142 | 2.418 | 5 / 114 |
| On | 1.155 | 2.152 | 7 / 120 |
| Off | 3.317 | 11.445 | 10 / 66 |
| Off | 3.962 | 11.348 | 2 / 64 |
| Off | 1.975 | No selection | 4 / 0 |

All three enabled trials reached a measured light input of 0.395183 for both proxies. Static sight lines varied as the AI moved. The last control had just nine clear soldier samples. These are times from probe startup with stationary targets, not a guarantee for moving players, night, shade or interiors. Strike counts measure the worker stream without player death or client acknowledgement.

To exercise the same switch in two actual games, add `--peer-light` to the private `--dual --patrols` command. It checks the fresh worker's engine markers after shutdown and fails the run if the requested modes do not match. It does not modify the installed server.

For this paired check use the current server package and a compatible worker executable, with the other paths from the single-worker guide. The worker root supplied below is a clean source, and the separate checkpoint is stopped.

```powershell
node harness/playtest.mjs --server $package --alpha $alpha --bravo $bravo --native --background --worker $game --dual --patrols $stoppedWorker --geometry $cordon --spawn $stockSpawn --peer-light
```

The first two runs used 0.6.5 clients, the 358232f worker and the current host scripts. Each passed 87 checks including isolated encounters, loss of health, per-client acknowledgements, both worker markers and both clean exits. First run health fell from 1 to 0.05 and 0.67015. The background repeat reached 0.05 and 0.58738. The tests require at least one acknowledged strike from the intended group and reject any duplicate or crossed strike. They do not require every in-flight strike to arrive before the test ends.

The managed server requests peer scheduling and native light updates for each compatible worker only when `npcCombat=true`. The combat option still defaults to false. As in xrRazom's xrr_sched_views.cpp, scheduling considers remote player positions. CoP PvP and pinned Monolith run CCustomMonster::shedule_Update but lack that peer view cache. The worker receives the options in its own process environment. The host and normal clients retain their settings. Older stock executables ignore these flags and cannot pass the harness marker check.

A third 87-check background run passed using the child-specific launch option in startWorker. Observed player health fell to 0.05 and 0.83497. All three trials used the same private daylight checkpoint. The server and both clients used loopback TLS on one PC. Repeating this in darkness and on other maps, and with a player moving out of cover, remains necessary.
