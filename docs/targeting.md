# Experimental host combat

Enable `npcCombat=true` only on disposable simulation workers. The setting defaults to false. Experimental persistent workers wait for native target cleanup before committing a save. The private host gives up to eight active players per zone an invisible-to-clients native stalker target. It suppresses movement, autonomous combat, inventory collection and normal interaction, strips starting items, and omits those targets from the published population. This lets ordinary Anomaly enemies evaluate relations, visibility and attacks against the accepted player positions. These targets use the worker actor's community. They can still influence AI and scripted state. Never use them in a world you intend to keep.

The server gives each active connection a random target handle, scoped to its current worker. The host accepts only recent position snapshots, retires departed targets, attributes incoming hits to the struck handle, and reports the raw native power and direction. The server routes matching pending hits only to that session. The receiving game submits each event once using its own actor as the local source placeholder and a torso bone, leaving local armor, wounds and health callbacks in effect. A native attacker ID is meaningful only on the host. It cannot identify the same object on a client. Client armor and resulting health are still client-resolved. The Lua hit path cannot preserve bullet penetration or reconstruct precise bone hits, and the placeholder changes killer attribution.

## Verification

Add `--incoming` to the native [two-client harness](../harness/playtest.mjs). One player approaches a native bandit while the other stays in Rookie Village. The test records the host hit sequence, source, direction, recipient acknowledgement and measured health loss. A Windows DX11 run on 2026-12-30 recorded a close-range strike by the wounded bandit. Exposed health moved from 1 to 0.92560. The distant teammate received no hit.

Use `--ballistic` for the stricter ranged test and `--incoming --mutant` for the creature test. A wandering or passive group can leave the test area. A timeout is a failed run. The [routing test](../test/host-combat.test.mjs) checks stale sessions, wrong levels, duplicate delivery and malformed events.

## Keeping an encounter active

In Cordon several distant bandits could see and select a target while failing to produce a hit. Moving the private actor near a second encounter produced a confirmed native Fort pistol hit. The experimental host now tries to place its private viewpoint on a nearby navigation node when a player shoots or becomes an enemy target. It waits at least 12 seconds between moves. The private actor is excluded from targeting through the stock enemy-evaluation hook. The actor still exists, so world triggers and interference from it remain risks. Multiple distant fights on one map require a native simulation solution.

Run `node harness/native-combat.mjs --game GAME --output NEW_DIR --enemy dog` to exercise real AI with a synthetic moving player and no visual client. The test aims a PM ray at an existing creature and requires an attack from that species. Use `--enemy bandit` to require a ballistic response from a bandit. The game chooses its own population. A Cordon run recorded a wound with 0.35 raw power from a brown dog after another dog in its group was hit. This isolates the host half of the damage path. The paired harness remains necessary to check final damage on a real actor.

The paired `--ballistic --geometry CORDON_FOLDER` test on Windows observed the same wounded bandit fire back, a host projectile hit, and native health falling from 1 to 0.0394 on the exposed actor. Its distant teammate's health remained above 0.35 after a prior revive and that client received no hit reports. The test measures routing and actual health change. It does not establish damage parity with single player.

## Live mutant attack

In a two-client dog-pack run the host registered two melee strikes from different dogs. The targeted player fell from 1.000 to 0.68343 health. The distant teammate remained at roughly 0.35 with a slight recovery and received no strike. This checks recipient routing in one pack, with one exposed player.

## Shutdown and restoration

Run `node harness/native-save.mjs <source-game> <new-worker> --combat` on an isolated copy. The test publishes a synthetic connection near a native stalker, waits for an online stand-in, kills a stock stalker and requests shutdown with the target still active. The worker freezes target creation, removes tracked targets and their items, waits for the engine objects to disappear and releases the callbacks before issuing a save. If cleanup cannot finish, the stop timeout leaves the previous generation in place.

In a local DX11 run the expected dead stalker returned with its original ID after process replacement. The temporary target was absent from the restored population. This is an orderly shutdown check. An engine crash during a fight, residual story changes and conflicts with other mods still need validation.
