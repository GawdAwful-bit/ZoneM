# Host-owned Anomaly simulation

This guide covers the development branch. Use the [Windows playtest guide](playtest.md) and [release notes](releases.md) for the signed packages. Keep the launcher, game scripts and server on the same build.

## Who owns the world

The server runs one isolated Monolith process per active map. Each uses the stock Anomaly population system. Each process uses its own game directory, options, appdata and saves. Cordon starts before the first login. Only the assigned process publishes AI for a given map. The Node server remains headless. The simulation currently requires Windows, DX11 and a desktop session. It still has a native actor, and the game limits which entities are online.

The host exports complete snapshots of online stalkers and mutants with a sequence number and lifetime IDs. The server rejects partial frames, expires stale snapshots after five seconds and selects the nearest 112 bodies within 120 metres of each accepted player position. Joining players do not contribute NPC positions or health. The server expands the native switch distance to cover remote players at the other end of the level. The current bridge does not replicate offline groups.

Player games suppress the normal initial population and smart terrain respawns. They render local, non-colliding models from the host packets using known stock visuals. Missing or unrecognized models are skipped. The client never creates a local squad from a packet. The harness separately measures visible model transforms and counts actual local AI objects.

## Running an isolated host

Use matching development packages. Install Anomaly and Monolith through the matching launcher first. Exit the game. From the Windows server folder, make a separate worker installation in a new directory.

```powershell
.\node.exe worker.mjs setup "D:\ZoneM\Game" "D:\ZoneM-World"
```

Set `simulationGame=D:\ZoneM-World` in the host's private `server.cfg`. Run the regular setup and start scripts. The server waits up to two minutes for the first complete population snapshot before listening. If Anomaly exits, the server shuts down. Leave the worker window running and stop the server with Ctrl+C. A blank setting disables the simulation and leaves just the player network. Never point the server at a player's active game. Large read-only game archives may be hard-linked on the same drive. Keep game files, accounts and worker data out of source control and releases.

## Cordon and Garbage

Optionally provision a second worker in a separate directory with the same setup command. Set `garbageGame=D:\ZoneM-Garbage` in addition to `simulationGame=D:\ZoneM-World`. Leave the optional path blank for a Cordon-only host. Both installations must have their own writable files. The client needs no extra installation.

Anomaly still loads each map. The launcher keeps the same authenticated connection alive during the load. The server checks the last accepted position against the two known crossings and selects the landing point from stock game data. It starts Garbage on the first crossing or when restoring a character saved there. Subsequent arrivals reuse that process. The server saves the destination and sends a fresh view of nearby players. A failed transfer leaves the character at the source. When the [worker limit](zone-capacity.md) is reached, eligible empty maps can be saved and unloaded. Occupied maps stay resident.

Each process still has its own ALife simulation and publishes its assigned map. With `persistSimulation=true`, the server [checkpoints the native worlds](worker-saves.md) on a schedule and at clean shutdown. Characters and supported gear use the server database. Players do not choose a save slot. The [squad authority experiments](squad-world-checkpoint.md) transfer ownership between stopped workers. They do not merge two occupied maps or reconcile general quest state.

## Repeatable test

Use two disposable installations and a separate disposable worker. The combat test deliberately takes the characters to an existing encounter and can kill actors in that temporary world. Do not run it against a personal game.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --worker C:/Test/World --native --combat
```

Replace `--combat` with `--mutant` to shoot and loot a wild mutant. Native spawns, movement and loot vary between runs. The test can fail if it cannot locate a suitable target or the body has no supported items. To test the packaged server starting and stopping its own simulation with zero players, run `node harness/worker.mjs C:/Test/Server C:/Test/World` separately.

Use `--worker C:/Test/World --garbage C:/Test/Garbage` in place of the combat options for the separate map test. This exercises the ordinary server configuration with two real clients. The test starts at the first crossing and checks split play, reunion in Garbage, return to Cordon and exactly one start per zone. Add `--returning` to seed one saved character in Garbage.

For combat runs the harness starts its own worker and keeps it alive when restarting the network server. It modifies only its own temporary SQLite character positions to move the players. It does not create targets or move them to a test room. Removing `--combat` runs a non-destructive movement and population check in the disposable game. The `--internet` option uses a local test directory. The reports contain private test credentials.

## Verified locally on Windows

The [two-map test](../harness/playtest.mjs) passed 23 checks using the first stock Cordon–Garbage crossing, in both directions. The harness moves the test actor to the same waypoint used after the travel prompt. The native level changer loads the destination. Each client logged in once. The players saw each other again in Garbage and later in Cordon, with two host processes total. Both received the same tushkano ID while together in Garbage. A second run passed 20 checks, including a fresh client launch restoring a character in Garbage while another player was in Cordon. The second crossing has only been checked against stock location data and automated server tests.

One PC ran two independent DX11 player games and a third DX11 process for Anomaly AI. The [two-player harness](../harness/playtest.mjs) passed 88 checks with Cordon collision data, TLS and a local test directory. Both player games had over 21,000 ALife records and zero local stalkers or mutants when audited. The harness checked both the native registry and bound game objects.

- One ordinary stalker moved 2.75 m on the host. The same two samples measured 2.48 m and 2.75 m in the two rendered games. The check allows 1.5 m for interpolation and sampling delay.
- Both players fired their PMs at the same stalker. They saw the wound, then the corpse after seven rounds. One player received a round of worn 5.56×45 FMJ. The test compared the host receipt with the change in that player's actual inventory.
- Separate runs followed an existing dog and cat through damage, death and loot. The dog yielded meat and the cat yielded a claw. These are examples of the game's loot rolls. No fixed reward is configured.

## Current limits

- Cordon and Garbage are the initial playtest scope. Additional workers and geometry can be configured on the development branch. [Recorded native crossings](portal-prerequisite.md) cover only part of the [map catalogue](catalogue.md).
- The host sends poses, health, visual references and targets. Rendered models have limited animation coverage. Dialogue, trade, quests and replica collisions are still missing.
- The server checks weapon reports and the native fire ray against approximate body bounds and available static geometry. [Magazine checks](shot-policy.md) still rely on observations from the player game. The host applies damage. Ballistic travel, penetration, hit zones and equipment effects remain incomplete.
- With `npcCombat=true`, [native enemies can target individual players](targeting.md) through temporary host objects. This experimental mode defaults to eight simultaneous targets per worker. [Range trials](gunman-range.md) have inconsistent results, and the [32-target check](target-capacity.md) measures readiness and cleanup only.
- Use within 2.5 metres opens the [host-backed item list](loot.md). Equipment, quest items, hunting-kit bonuses, dropped weapons and exact item metadata remain incomplete. The server [restores supported inventory](inventory.md) across restarts. Unsupported items and ordinary local changes can still be lost. Use disposable sessions.

## Hit reactions

The host increments a per-creature impact counter on native damage callbacks. New attachments take their first counter as a baseline. A newer counter can trigger a verified stock cycle or a [directional hit effect](creature-hit-fx-flow.md). The effect overlays the current gait. A cycle temporarily takes over before locomotion resumes. If neither is available the replica continues its movement. This avoids treating slow bleeding or duplicate samples as a new shot. Several hits between two observations can coalesce. A lethal update takes priority over a flinch.

Use the native playtest command with `--bandit --reactions` or `--mutant --reactions`. The mutant check prefers a living dog in the host's native population. The harness measures the head bone relative to the root on both clients. A hit on another bandit in the same group is checked against the actual host target.

In the local DX11 run both bandit skeletons returned to walking after the stock torso hit. Their peak vertical displacements were 6.9 and 14.9 cm across 47 samples each. A blind dog returned to idle with 21.4 cm and 21.4 cm movement. That dog's separate loot check could not obtain a part. The checks establish movement and recovery, not how natural a particular blend looks. See [replica tests](../test/replicas.test.mjs) for duplicate updates and initial state.

## Combat presentation

The host reports separate impact and attack counters. A weapon discharge and a rapid set of projectile callbacks can describe the same shot, so the host coalesces attack observations within 120 ms. Mutant melee-state changes are coarse cues. They cannot describe every swing. Only the separate damage callback can cause a wound. A dying character uses the stock opening motion before the static prone pose. Physics ragdolls remain unsynchronized.

Run the native paired test with `--held --combat` to check actual hand attachment, fire, downing, revival, native loot delivery and ledger ownership. In the local 2026-12-30 run the second game measured a PM origin 8.74 cm from the grip on the first player's skeleton. The measured forward vector was approximately (1.000, 0.010, 0.002) during the pistol aim cycle. Other supported weapon meshes still need real-client checks. All models are loaded from the local verified game.

## Simultaneous travel

Use the paired harness with a disposable Cordon worker and add `--garbage <second-worker> --simultaneous --duplicate`. On Windows both real games loaded Garbage while its first host was starting. The server sent both transfer replies after one shared worker became ready. The players saw each other in Garbage, split across both maps and returned on their original connections. There was exactly one worker for each map. A separate TLS connection reusing the first player's invite received ALREADY_ONLINE and both games stayed connected. The duplicate attempt used a protocol client.

The additional stock Darkscape and Agroprom locations have separate worker and geometry checks. The two-game simultaneous travel result applies to Cordon and Garbage only.

## Remote firing

Add `--firing --held` to the paired native check. A real PM discharge moved the hand of the remote player by 10.27 cm over 27 sampled frames, using the stock 367 ms firing motion. The attachment returned to an idle cycle. The host also publishes active PM, AK-74 and BM-16 weapons on living stalkers, using the independent attack serial for discharge. Unrecognized models stay hidden. A simultaneous wound takes priority over firing. The [renderer tests](../test/renderer.test.mjs) cover that overlap.

## Lethal impacts

Use `--death` with a Cordon worker for a human or add `--family dog` for a blind dog. This mode checks skeletal displacement during the lethal transition and the settled state in both clients. It skips looting unless combined with a separate transfer check. A stock stalker used norm_death_0 for 1,367 ms with 1.30 m of measured head movement in each game. The dog death_init by itself produced zero movement over 22 and 23 samples. The updated blind dog transition now passes the stricter [local joint check](npc-reaction-live.md#paired-windows-observations) in both games. The renderer now rolls the mutant attachment onto its flank over that starter's duration, raising the root to clear the ground. In the next live dog run both clients observed 0.679 m of head movement over 26 samples during 367 ms. This measures a controlled transition. Terrain-aware native ragdolls remain open.

Use `--retaliate --geometry <Cordon-geometry>` to require a firing cycle for the same host NPC that injured the exposed player. In a live run a TT-33 bandit fired, the targeted player lost health from 1 to 0.06341 and the distant teammate received no strike. The renderer resolves additional weapons from local Anomaly configuration and checks the model prefix, file existence, slot, hand dependence, offsets and orientation. Only section identifiers travel over the network.

### Additional hit checks

The paired harness accepts `--reactions --family boar` and `--reactions --family flesh`. Both returned to normal movement after a host wound. The boar used critical_hit_head_0. The flesh used critical_hit_torso_0. The two clients measured about 59 cm of head motion on the flesh. These results apply to the tested stock variants.

The two-client hidden-worker run with a stock tushkano_normal killed the target on the first round. Both clients measured a 334 ms death_init and 50 cm of movement over 23 samples. This verifies a lethal transition only. The paired harness now rejects deaths, different hit clips and attack cycles as evidence of nonlethal recovery. Single-map runs also use the same persistent story ownership registry as managed workers.

### Native reload

Add `--held --firing --reload --rejoin --death` to the paired native scenario. A live 9×18 PM reload increased the magazine from seven to eight with one fewer compatible reserve round. The remote hand moved about 61 cm during the stock reload and resumed the idle cycle. The rejoin stage closes one game and requires its replacement to recover the same inventory from the server and see the same corpse without replaying its death. No ammunition was created for the test. Reload observation is based on the active item's native state, with local stock clip selection. It does not reproduce per-shell timing.

## Mutant movement audit

Run `node harness/mutant-cycles.mjs PATH_TO_PRIVATE_MESHES/monsters` with unpacked stock 1.5.3 models and motion libraries. The harness executes the client Lua tables and reads the motion names in the actual model or its referenced library. It rejects missing cycles, unsupported paths and malformed motion indexes. Keep these assets outside the repository.

The audit verified idle, walk, run and terminal poses for all 120 models in 25 allowlisted directories. A shared walk covers giant variants without a common run. Crows have separate flight and death cycles. The renderer previously mapped four directories. Tests exercise walk, run and death on five additional models and verify the body never returns to a walking or idle pose after death. This checks clip selection. It does not establish stride speed, native hit feedback or screen appearance on every variant.

CoP uses the monster animation controller's LL_PlayCycle in xrGame/ai/monsters/control_animation.cpp. xrRazom checks the mirror's control and current motion before and after a turn in xrr_mirror_apply.cpp. A ZoneM render attachment has no AI animation controller. It uses native play_motion with the existing movement thresholds and verified stock names. Monolith's Fmesh.h, SkeletonAnimated.cpp and SkeletonMotions.cpp define the embedded chunk 14, legacy motion reference 19, counted reference 24 and the numbered motion records. The audit reads those records instead of scanning for incidental text in mesh data.
