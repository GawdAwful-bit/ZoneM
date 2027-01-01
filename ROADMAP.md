# ZoneM core roadmap

The release goal is a persistent, server-authoritative multiplayer world that can run without a host player's game. Housing, business management, player missions and server-specific PDA extensions stay deferred until the core passes the release gates below. Their existing prototypes stay disabled by default.

Update this file in the same change as each milestone. Link the test or report that demonstrates progress, and keep unresolved limitations visible. A single machine's bot count is a benchmark, never a published player capacity.

## Check existing multiplayer behavior first

For every task and follow-up, trace the [original PvP and xrRazom paths](docs/references.md), check them against pinned Monolith, and record what can be reused before implementing anything new. The [project instructions](AGENTS.md) apply to all contributors and delegated tasks.

## Release scope

- **Private playtest available.** The [0.6.5 packages](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.5-playtest.1) are available. A remote friend joined the previous build. Use disposable characters. Verify the updated build on two independent PCs, including terrain in Cordon and Garbage.
- **Limited public alpha candidate.** Keep the initial scope to two players in Cordon and Garbage. Test independent PCs, launcher updates, different zones, repeatable combat and revives, item ownership through interrupted transfers, and reconnects after a server restart. Publish supported and unsupported actions with the build. Avoid promising shared progression or larger groups until verified.
- **Full core release.** The remaining gates include a single persistent NPC world across active maps, general inventory and progression, renderer-free hosting, and a supported player count established under real load.

## 0. Foundations · baseline verified

- [x] Run a standalone server with credentials, optional TLS, spatial replication, delta updates and persistent transactions. [Protocol](docs/protocol.md)
- [x] Test the server and Lua bridge in CI and exercise a real Anomaly process against a synthetic peer. [Game harness](docs/game.md)
- [x] Establish reproducible loopback measurements, including a 512-client position-only hotspot. [Measurements](docs/load.md)

## 1. Remote players and two-client tests · active

- [x] Launch two isolated Monolith game processes and connect both to one independent server with no manual input. [Paired harness](harness/pair.mjs) checks distinct live actors, two-way observation, timeouts and cleanup.
- [x] Create a world-space character per visible remote ID using [Monolith attachments](client/gamedata/scripts/zonem_render.script). Verified movement in both directions, facing, departure and both clients' screenshots in Cordon using a common model.
- [x] Smooth position and heading updates, interpolate across the heading wrap and expire stale models. [Renderer tests](test/pair.test.mjs)
- [x] Exercise re-entry under a persistent character ID, disconnect recovery under 120 ms simulated round-trip latency, process replacement with a surviving peer, and map changes in real clients. [Paired harness](harness/playtest.mjs)
- [x] Reject a duplicate TLS login while two real clients are online. Verify simultaneous map changes on the original connections. [Paired travel checks](docs/simulation.md#simultaneous-travel)
- [x] Attempt a second login as Alpha from Bravo’s running game and recover Bravo’s original profile without restarting either game. [Duplicate login harness](docs/duplicate.md)
- [x] Add movement-driven walk, run and idle cycles with [renderer tests](test/renderer.test.mjs). Confirm visual quality during player testing.
- [x] Show a crouched remote skeleton and switch between allowlisted local outfit models. Replicate an armed indicator. Confirm a test crouch with a measured change in remote head-to-foot height.
- [x] Attach a stock PM to the remote hand and read its position and orientation from the second game. Test gun removal and allowlisted PM, AK-74 and BM-16 models in the [renderer suite](test/renderer.test.mjs).
- [x] Drive remote PM firing from confirmed shots, sample hand displacement and restore the preceding gait. [Live checks](docs/simulation.md#remote-firing)
- [x] Observe a native PM reload and verify remote hand motion, magazine increase, reserve consumption and return to idle. [Equipment](docs/simulation.md#native-reload)
- [x] Exercise remote [per-shell reload animations](docs/player-visuals.md) for stock slots 9 and 10 using renderer tests. Live coverage remains limited to selected weapons.
- [x] Exercise [render-only attachments](docs/visual-only.md#native-dx11-result) in a separate experimental client. Test motion, physics isolation, teardown and reuse.
- [x] Run two [patched Monolith clients](docs/visual-only.md#native-dx11-result) from fresh directories. Verify independent render transforms and fix an intermittent stock DX11 shader compile failure on cold startup.
- [x] Map 26 [stock weapon sections](docs/player-visuals.md) to remote meshes and test animation changes and interrupted reloads. Live grip coverage is partial.
- [x] Package [13 stock outfits and 17 AK-74 variant mappings](docs/renderer-loadout.md) and verify accessory bone selection and failed-update recovery in Lua. Live character verification remains open.
- [x] Pass the [paired stock rifle check](docs/loadout-live.md) in two DX11 games. Verify the native AK-74 has zero upgrades, the peer hides all three addons, the gun follows the hand during walking and the original gear survives cleanup.
- [x] Relay the [Drought and Predator outfits and three additional shotguns](docs/renderer-loadout.md#additional-stock-outfits-and-shotguns). Match their stock models and reload animations in asset and scene tests. Live MP-133 hand placement and reload interruption passed on the two outfits.
- [x] Choose [nearby equipment and wounded state](docs/crowd.md#nearest-player-selection) with the same distance ordering as movement. Test a late wounded arrival among 121 peers and a one-peer cap over TCP.
- [x] Match four [L85A1 world models](docs/renderer-loadout.md) to the stock weapon sections, including the fixed optic and optional suppressor. All 62 focused tests passed with extracted stock assets. Paired L85A1 verification remains open.
- [x] Automate the [MP-133 reload and outfit swap](docs/loadout-live.md#paired-mp-133-reload-and-outfit-handoff) on a private pair, including interruption and cleanup. Two real DX11 games passed all three stages, six shells, a crouched reload interruption, outfit grip checks, fixture cleanup and reconnect.
- [x] Run the [remote player safety audit](docs/remote-player-safety.md) with 47 peers, roster changes, malformed frames and injected model failures. A failed attachment now releases its carrier and leaves the other actors visible. The 48 focused checks use simulated engine bindings. The [native Cordon walk](docs/remote-peer-walk.md) passed in both directions with both renderers. A stationary peer added no measurable blocking in these runs. Crowd collision, camera and save behavior still need verification.
- [ ] Match additional outfits, aiming, other reload styles and held weapons. Confirm remote representations cannot independently fight, talk, loot, alter saves or block simulation. Test large crowds and define visual budgets.

## 1B. Installation and server browser · playtest

The [0.5 two-player Cordon playtest](docs/playtest.md) remains the downloadable baseline. Development of the [host-owned simulation](docs/simulation.md) runs separately. Focus on shared NPCs, damage and ordinary inventory before optional gameplay modules. A friend connecting over the internet is still needed to verify external reachability.

- [x] Build a [Windows dedicated server ZIP](docs/dedicated.md) with a bundled runtime, start script, validated `server.cfg`, account and TLS settings, module list, persistent database, logs and a generated private loopback invite. [Startup tests](test/dedicated.test.mjs)
- [x] Package an [opt-in Monolith client](docs/client-engine-package.md) separately from the standard feed. Verify replacement and rollback hashes in a disposable folder and distinguish a running managed game from separate dedicated workers.
- [x] Build a [Windows launcher](docs/launcher.md) with drag and drop for a verified Anomaly 1.5.3 installation or the official full archive. Stage the game, Monolith MT and ZoneM inside its directory. [Installer tests](test/installer.test.mjs)
- [x] List saved private invitations with ping and population and keep game files out of the launcher ZIP.
- [x] Generate TLS certificates and private invites for local and forwarded addresses, with a separate optional Windows Firewall helper. [Provisioning tests](test/provision.test.mjs)
- [x] Expose tick rate, visibility settings, live ban lists, health and audit reports, character persistence and [backup management](docs/backups.md). [Server settings](docs/dedicated.md)
- [x] Accept an existing game in [server setup](docs/setup-worker.md), validate [multi-map provisioning](docs/provision-zones.md) and check [launcher install readiness](docs/launcher-ui.md).
- [x] Configure the first four separately provisioned simulation maps with [verified stock portals](docs/map-verification.md).
- [x] [Rehearse the reciprocal Darkscape route](docs/paired-route.md) against stock data and check paired client traces. [Two DX11 games](docs/paired-route-live.md#january-1-native-evidence) crossed in order and returned on their original logins both on loopback and with 60 ms of delay each way. Three workers were configured and only the two visited maps started.
- [x] Start native populations on 21 [stock surface maps](docs/catalogue.md), validate round-trip routes, and reserve occupied maps during bounded cold starts. [Lifecycle checks](test/zones.test.mjs)
- [x] Add optional new-character [map rotation](docs/rotation.md) for Cordon and Garbage. Verify ordered admissions, prewarming, capacity checks and saved spawns with the dedicated server and an injected worker.
- [x] Show compatibility and map, preflight credentials and automatically start fresh Cordon sessions from **Join server**. Check loopback TLS, two independent launcher installations and server restart recovery. [Playtest harness](harness/playtest.mjs)
- [x] Return a server manifest for the pinned game, engine, optional geometry and module schemas. Verify the supported game files before launch. [Content tests](test/content.test.mjs)
- [x] Resolve and verify optional server-selected [sound and texture packs](docs/packs.md) from local files. Test preflight, dependency resolution and safe cleanup.
- [x] Exercise failed downloads, stale partial imports and retries with [installer fixtures](test/installer.test.mjs). Reject [incompatible builds](test/playtest.test.mjs) before launch. Keep game archives, credentials, settings and saves out of distribution.
- [x] Run two independent archive imports with the packaged bridges and server core on one PC. Both fresh DX11 clients passed all 19 [paired checks](docs/pair-setup.md#verified-package-run).
- [x] Exercise the [offline Windows update and rollback](docs/update-rehearsal.md), including signature rejection, a locked executable and preservation of profile and invite fixtures.
- [x] Check the stock DX11 distant landscape pass in a real game and replace the missing shader fallback using the local stock shader. [Terrain diagnostics](docs/terrain.md)
- [ ] Verify the reported black Cordon patches and invisible Garbage terrain on the affected RTX 4070.
- [ ] Verify two clean PCs joining a separately installed server through the launcher without editing files or using developer tools.

## 1C. Official browser and persistent identities · v0.3 playtest

- [x] Deploy the [official HTTPS directory](docs/master.md) on Cloudflare Workers with a SQLite Durable Object. Support a standalone master for other communities. Verify live list and challenge responses and test signed registration, invalid proofs, removal and 60-second expiry with the [local Worker harness](harness/directory.mjs).
- [x] Add opt-in listings, unlisted direct connections, passwords, favorites, history and private invites. Keep server publishing off by default. [Browser tests](test/browser.test.mjs)
- [x] Persist a player signing key across launcher moves and renames. Authenticate each profile against its TLS session. [Protocol](docs/protocol.md)
- [x] Pass all 32 checks in the [two-client discovery run](docs/playtest.md) with packaged DX11 clients, isolated identities and a local directory. Verify bidirectional motion, departure, restart recovery and server removal.
- [x] Verify a signed full-package upgrade from the v0.2 ZIP against the [published v0.3 prerelease](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.3.0-playtest.1), including the WPF restart, both installed scripts and preservation of test saves, invites and profile data. Run `node harness/update.mjs path/to/older-launcher.zip --github` on Windows to repeat against GitHub, or omit the flag for local signed artifacts. [Update harness](harness/update.mjs) and [rollback tests](test/swap.test.mjs)
- [ ] Test a consenting public game host from a separate internet connection. Verify reachability, login, removal, sustained directory usage and rate limits. Test the update flow on a second PC.
- [x] Add [encrypted identity backup and recovery](docs/profile.md) to the Windows launcher, including a safety backup of the old profile. [Recovery tests](test/profiles.test.mjs)

## 2. Authoritative sessions and movement · active

- [x] Check a shared build identifier and map, assign starting positions, reject impossible movement and resume the same character after a short network interruption. [Session checks](test/playtest.test.mjs)
- [x] Check installed Monolith, binaries and stock content in the launcher, support revocation, and save character IDs and accepted poses across server restarts. [Persistence tests](test/persistence.test.mjs)
- [x] Load local Cordon geometry for optional server-side checks against static walls. [Geometry](docs/geometry.md) covers the limits of a waist-height line test.
- [x] [Correct shallow portal spawns](docs/movement-placement.md) before checkpointing in enforce mode. Verify departure on stock collision geometry and preserve the adjusted height on reconnect.
- [x] Exercise standing and crouched [capsule collision](docs/clearance.md), including in-place posture changes and optional server audit and enforcement. Verify static obstruction samples on 24 surface maps.
- [x] [Replay movement corrections and wall contact](docs/movement-clearance.md). Check 198 foliage crossing directions in Rookie Village and eight portal departures. Keep enforcement optional while native settling is under review.
- [x] Match stock [bush collision](docs/geometry.md#bush-collision) in the movement and capsule checks and verify both directions against Rookie Village geometry.
- [x] Verify [stock Cordon brush and wall contacts](docs/movement-obstructions.md) with 40 native walks. Match Monolith’s narrower upper body. All 1,094 real movement updates passed server replay and all 20 forged wall crossings failed in each mode. Live network corrections remain separate.
- [x] Validate [stock portal shapes](docs/portals.md#source-contact-and-server-authority) against accepted player positions. All 32 recorded transitions and a delayed two-client Cordon–Darkscape round trip passed.
- [x] Block [vertical movement through a slanted Cordon panel](docs/movement-steep-vertical.md) without rejecting clear vertical moves. All 28 focused geometry and movement checks passed on the stock fixtures.
- [ ] Expand server authority beyond Cordon spawn and speed checks to collision, level portals and movement prediction. Handle predictions, teleports, death, respawn and reconnect without duplicate actors.
- [x] [Replay identical traces](docs/replay.md) under latency, jitter, disconnects and slow receivers. Bound simulated queues and measure recovery and correction error. Extend these measurements to external players.

## 3. Shared world simulation · active

- [x] [Sample walking NPCs more often during combat sessions](docs/motion-pacing.md#occupied-worker-cadence). Keep idle sampling unchanged and verify that the client request rate stays constant. Measure the higher worker cost live before release.
- [x] [Recover motion after delayed walking samples](docs/motion-pacing.md). On the fixed burst replay, paused frames fell from 40 to 31 for an NPC and from 117 to 91 for a player. Live frame pacing remains unverified.
- [x] Smooth NPC and mutant movement between distinct poses. [Replay and real-client walk](docs/npc-cadence.md) cover jitter, turns, stops and scene polling.
- [x] Measure [scene bandwidth](docs/scene-load.md) with 64 synthetic clients and 160 NPCs. Test negotiated NPC rows on the development branch.
- [x] Compare the same movement distance in either join order and [diagnose late network samples](docs/network-timing-timeouts.md) without logging credentials. Seven clean, impaired, timeout and compact scene checks passed with the existing limits.
- [x] Verify [compact scene recovery](docs/network-timing.md) after delayed and irregular transport with two real bridges and generated actor reports.
- [x] Validate [compact NPC updates on both real clients](docs/network-timing.md#two-native-clients-on-065) across ten TLS sessions with forced transport loss, server restart, movement, a shared death, both search prompts and a single loot winner.
- [x] [Replay measured NPC motion](docs/pacing-replay.md) and exercise the updated position blending on two native clients in a crowd.
- [ ] Verify movement and combat timing over the internet, including visible frame pacing.

- [x] Pin Monolith MT 2026.12.26 and independently load the Cordon graph and static collision files on the server. Keep game data outside source and release archives.
- [x] [Exercise a live Cordon worker clock](docs/worker-clock.md#live-cordon-test). Verify bounded morning catch-up, read back the sky, slow an ahead worker and release control on stale input.
- [x] [Publish the same clock to active map workers](docs/worker-clock.md) and exercise bounded corrections through three simulated days. Off by default pending live ALife evidence.
- [x] Persist a world epoch and send time-of-day and weather targets. Read both values back from the two real games. Local scripted effects can temporarily interrupt synchronization.
- [x] Run one host-owned Anomaly process before any player joins. Suppress player-side population and respawn rolls. Verify that two real clients render named and dynamic host NPCs while reporting zero local NPCs and mutants. [Playtest harness](harness/playtest.mjs)
- [x] Verify a moving host character in two real clients. Compare the same identity against both rendered transforms. Exercise player fire, native death and one-item corpse transfers for ordinary stalkers, dogs and cats. [Local results](docs/simulation.md#verified-locally-on-windows)
- [x] Verify the [packaged server](harness/worker.mjs) starts, advances and stops a stock Anomaly simulation with zero players.
- [x] Drive hit reactions from host damage events. Measure actual skeletal movement and recovery to idle or walking in two clients for blind dogs and bandits. [Reaction checks](docs/simulation.md#hit-reactions)
- [x] Start a stock death clip when a living replica dies, then settle into the corpse pose. Keep existing corpses prone on initial observation. [Replica tests](test/replicas.test.mjs).
- [x] Verify [lethal transitions](docs/simulation.md#lethal-impacts) for a stalker and blind dog and match a live TT-33 firing cycle to the native bandit that damaged a player.
- [x] Measure native wound reactions and return to locomotion on [boar and flesh variants](docs/simulation.md#additional-hit-checks).
- [x] Verify a late game process rejoins the same corpse from the server without replaying its death or receiving a second grant. [Paired harness](harness/playtest.mjs)
- [x] Verify a Tushkano lethal reaction in two real games. Require both living skeletons to finish a matching hit motion before crediting nonlethal recovery. [Reaction checks](docs/simulation.md#additional-hit-checks)
- [x] Verify [simultaneous lethal shots and contested loot](docs/lethal-live.md) on a stock Cordon stalker. Two TLS controllers, two magazine debits, one native death, one native removal and one durable owner passed. A second run restored the same native corpse from a sealed checkpoint, rejected both repeat claims and kept a single four-round ammo grant.
- [x] Integrate [paired joint motion measurements](docs/npc-reaction-live.md) for NPC hits and deaths. Both Windows games passed stock bandit and dog impacts and stalker and dog deaths. The blind dog and boar use verified stock impacts before settling. The moving boar cleared 102 paired checks across a mid-fight session change. Full host ragdoll replication is open.
- [x] Send a [new shot on the next game update](docs/lethal-pair.md#publication-timing-and-approach-after-a-death) and batch subsequent shots. The new paired run recorded a 50.93 ms gap and one death. Recheck the elevated corpse approach in both games after the Cordon geometry replay.
- [x] Verify [two simultaneous lethal shot attempts and one contested loot transfer](docs/lethal-pair.md) in two rendered Windows games. Both pistols debited one round. The shots were admitted 1.037 ms apart, followed by a single death and one acknowledged stalker patch.
- [x] Audit [stock motion selections on all 120 creature models](docs/creature-clip-coverage.md). Use the stock lurker jump attack and preserve movement when a hit has no verified animation cycle. Only 42 models have a verified nonlethal cycle. Additive hit effects require separate engine support.
- [x] Add an experimental [native additive hit effect](docs/attachment-hit-fx.md) for 43 stock models. Require a verified direction and matching lifetime before playing a reaction.
- [x] Carry [stock impact direction](docs/creature-hit-fx-flow.md) through worker, scene, bridge and renderer, matching the latest counter for that creature. The [native binding compiled](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53139429043). Verify the blend during a real two-client engagement.
- [x] Add an [unattended two-client hit reaction check](docs/creature-hit-fx-live.md). Require one nonlethal stock hit, matching blend receipts, movement and melee. Native confirmation is pending.
- [ ] Verify additional creature families. Match attack and corpse poses to host motion, including terrain.
- [x] Verify that a stock bandit can hit one player on the host and only that client takes native damage. [Experimental targeting](docs/targeting.md).
- [x] Verify actual ranged return fire from a wounded bandit. Only the exposed game received a ballistic hit and lost health. [Targeting and limits](docs/targeting.md).
- [x] Route a live dog pack’s melee damage to the attacked player only. [Two-client evidence](docs/targeting.md).
- [x] Run the [stock dead-stalker first search](docs/loot.md#first-search-of-a-dead-stalker) on the worker. With network delay, both clients saw the same six eligible rows and only one received the contested faction patch.
- [x] Replay two distant stock firefights in a [native worker](docs/active-objects.md) from a verified checkpoint using simulated player targets.
- [x] Compare [multiplayer active-object updates](docs/active-objects.md#multiplayer-workload-comparison) against the original list in the same native build. Neither setting reliably fixed return fire.
- [x] Pass [92 paired checks](docs/active-objects.md#two-client-patrol-result) with two real games in separate bandit and military firefights about 394 metres apart on the experimental worker.
- [x] Compare [native PvP and xrRazom targeting](docs/ai-reference.md) and [actor proxies](docs/peer-actors.md). Feed accepted, expiring player positions to an opt-in [worker scheduler](docs/references.md#scheduling-distant-fights) with a separate engine log check in the [duel harness](harness/native-duel.mjs). Verified the marker in disposable live workers.
- [x] Verify [stock navigation vertex placement](docs/targeting.md#checking-native-navigation-and-enemy-selection) at two separate player locations in a real Cordon worker. Servers with pinned portal data derive both IDs on the host.
- [x] Run the [per-player scheduler](docs/targeting.md#peer-scheduling-and-firearm-contacts) in two real games. Test stock firearm type and impulse on a separate isolated native worker. Repeated paired validation after the damage change and checked the [peer bone pass](docs/peer-bones.md#isolated-worker-results). One of two paired runs and neither skeleton trial recorded hits on both players.
- [x] [Trace hostility, sight, lighting and enemy selection](docs/targeting.md#perception-during-separated-firefights) in two distant firefights. Both targets sampled the visibility light floor. Test the original engine lighting calculation separately.
- [x] Compare [native lighting on and off](docs/targeting.md#matched-daylight-trials) in six worker trials, then verify simultaneous firefights in three consecutive runs with two real clients, including [background testing](docs/playtest.md#background-paired-tests).
- [x] [Measure light updates for all 32 scheduled targets](docs/target-capacity.md#per-target-light-updates) together and verify cleanup.
- [x] Add a [repeatable gunman range probe](docs/gunman-range.md) to distinguish target selection, actual muzzle direction and routed damage. [Six native runs](docs/gunman-range.md#january-1-native-measurements) produced one qualifying 55 m result. The 12 m and 30 m trials did not pass.
- [x] Add a [worker-only projectile trace](docs/gunman-aim-trace.md) to compare a stalker’s aim before dispersion with the actual launch and impact. Preserve stock ballistics and reject ambiguous matches.
- [ ] Resolve inconsistent return fire across distant engagements and verify it repeatedly with real clients. In [six controlled runs](docs/gunman-range.md#controlled-dx11-results), the same bandit acquired and fired at the target every time. Only one run confirmed an in-range hit by that shooter. The [native impact probe](docs/gunman-range.md#target-plane-and-native-impact-diagnostics) matched two hits at 12 m and showed all seven measured launches at 30 m aimed more than a metre sideways.
- [x] [Measure 32 distinct native player targets](docs/target-capacity.md) in one Cordon worker with synthetic positions, explicit removal, timeout, frozen input and a clean save. The server default remains eight per level.
- [x] Test [combat target handoff](docs/zone-combat.md) over TCP across Cordon and Garbage. The fixture uses simulated attacks and tests failed transfers, reconnects and a server restart.
- [x] Build a [live Cordon and Garbage combat harness](docs/zone-combat-live.md) with disposable worker-only stock targets. Two native workers passed all four dog retaliation checks across travel, reconnect and return. The test uses a controlled PM stimulus and TLS controllers.
- [x] Preserve the configured NPC combat setting and per-worker target limit when [adding a second map](docs/zone-combat.md#preserving-an-existing-combat-configuration).
- [ ] Expand individual player targeting to the full host population. Verify independent targeting, return fire, mutant attacks and damage received by the correct player. Use Anomaly's shared mutant loot panel for both humans and mutants. Preserve tool requirements and item metadata.
- [x] Preserve a native stalker corpse and its identity through a clean, full process restart using automatic [server world snapshots](docs/worker-saves.md). Reproduce with the [restart harness](harness/native-save.mjs).
- [x] Drain temporary combat targets before a native save and restore the same corpse after a host restart. [Host save test](docs/targeting.md#shutdown-and-restoration)
- [x] [Audit stock movement cycles](docs/simulation.md#mutant-movement-audit) on all 120 allowed mutant models. The renderer now selects model-specific locomotion for 25 directories. Live per-family checks continue.
- [ ] Check all creature families, late joins, stale data, simultaneous looting, missing visuals, distant squads and recovery after a host restart. [Simulation limits](docs/simulation.md#current-limits)
- [x] Keep player sessions connected across Cordon and Garbage. Reuse a shared process on arrival, isolate players on different maps, reunite them and return to the original Cordon session. [Two-map harness](docs/simulation.md#cordon-and-garbage)
- [x] Verify [four stock routes and two live workers](docs/map-verification.md) with map-specific geometry, clean shutdown and continued simulation without players.
- [x] Add optional Agroprom and Darkscape host directories. Start each map separately and verify a native population frame. [Zone lifecycle tests](test/zones.test.mjs)
- [x] Check stock graph and collision data for [24 surface maps and 71 directed routes](docs/geometry-catalogue.md) offline. Live transitions still need separate verification.
- [x] Enforce single-map publication and reject stale combat and loot commands for [audited stock story actors](docs/migration.md) using persistent ownership and native story evidence.
- [x] Trace native [offline squad movement](docs/alife-audit.md) and [visual replication](docs/proxy-audit.md) through Monolith. Native ALife tracks offscreen groups in one world. Each map process currently has its own registry.
- [x] Track an existing [three-member stalker squad](docs/squad-world.md#live-result) through a live save and cold worker restart. Confirm the same members, commander and persistent tag.
- [x] Follow an existing [offscreen squad](docs/squad-world.md#native-actor-travel) while one real actor changes maps and returns in a single saved ALife world. Verify its tag, roster and offline state.
- [x] Verify [squad inventory](docs/squad-inventory.md#live-result) through a native checkpoint and restart for two stock stalkers with loaded weapons. Repeat with an offline three-stalker squad in Rostok and verify each magazine count.
- [x] [Relocate a tagged stock squad](docs/squad-world.md#activating-a-relocated-squad) in one native world. Verify offline in Garbage, live when the actor follows and offline again when the actor returns to Cordon.
- [x] [Move a whole native checkpoint to a fresh Garbage worker](docs/squad-handoff.md). Retire the source first, then verify the same three living stalkers and commander after loading. Simultaneous worlds still need reconciliation.
- [x] Compare [independent Cordon populations](docs/world-diff.md#independent-cordon-captures) by verified story identity and report ambiguous claims without pairing ordinary NPCs by local ID.
- [x] Suppress conflicting [native and scripted story aliases](docs/world-reference.md) and stale references in the same worker frame. Verify recovery on a clean frame.
- [x] Invalidate stale hits and corpse inspections on a story character returning after withdrawal. [Authenticated handoff tests](test/migration-live.test.mjs) use simulated workers.
- [x] Compare [stock portal coverage](docs/portal-coverage.md) with production routing and the initial 24 surface meshes. The stock game has 124 cross-map changers. Keep unverified routes gated.
- [x] [Audit all 34 stock maps](docs/portal-batch.md). Static endpoint checks passed for all 82 scripted routes and 124 native changers. This does not enable additional routes.
- [x] [Start each of 21 registered surface maps](docs/portal-live.md) in a fresh worker and check live population, static movement and shutdown.
- [x] [Run a 54-leg native tour](docs/portal-live.md) in one worker, reaching all 33 connected maps and returning to Cordon. Verify movement on each settled arrival.
- [x] Verify [native level changer contact](docs/portal-contact.md) in both directions between Cordon and Garbage, including packet destinations and settled arrivals.
- [x] Recover a three-member [squad handoff across two interrupted fixture processes](docs/squad-reconcile.md) and prevent shared membership across squads, including after database upgrade. Native integration remains open.
- [x] [Check native squad ownership](docs/squad-roster-live.md) with two copies of a native checkpoint and an owner restart. Only the bound worker published the tracked squad in the harness.
- [x] [Bind managed squad publication to the dedicated host](docs/squad-publication.md#dedicated-server-setting) across restarts and reject duplicate ownership after a worker directory copy. This requires explicit roster registration.
- [x] Add [inline worker squad evidence](docs/squad-publication.md) to the managed simulation adapter. A native pair passed five checks through an owner restart. Only the original worker published the three tagged members. Both retained unrelated NPCs.
- [x] Track [tagged squad casualties](docs/squad-publication.md#member-deaths) in SQLite. Fixtures reject older live rosters. A native stalker run preserved the corpse and both survivors after a cold restore. An earlier military squad lost visibility of both survivors.
- [x] [Enroll eligible stock simulation squads](docs/squad-publication.md#automatic-enrollment) in an opt-in managed worker. A native three-member stalker squad survived enrollment, leader loss and a worker restart. Incomplete checkpoint recovery remains open.
- [x] Build a [common checkpoint probe](docs/squad-common-root.md) for simultaneous Cordon and Garbage workers. The [two native workers](docs/squad-common-root.md#january-1-native-run) agreed on all three offline squad members, six items and the three weapons’ ammunition across twelve comparisons.
- [x] Reproduce a [divergent native squad](docs/squad-common-root.md#casualty-split) and retain the owner's recorded casualty after rejecting a living duplicate and reopening SQLite. The [native replay](docs/squad-common-root.md#january-1-clone-reconciliation) persisted the death across a cold load but a surviving NPC gained the leader's rifle. A second [owner magazine replay](docs/squad-common-root.md#owner-magazine-replay) corrected a nine-round OTs-33 to the owner’s seven and verified the count on reload. A differing weapon parent blocked the save. The [weapon transfer test](docs/squad-common-root.md#opt-in-corpse-weapon-transfer) refused mismatched ground ownership and weapon condition. [Weapon condition evidence](docs/squad-common-root.md#condition-evidence-and-the-owning-result) also caught a dropped pistol at 5.1% versus 16.9% despite matching survivor inventories. Production handoff remains disabled.
- [x] Stage a [stock portal contact batch](docs/portal-gated-batch.md) for default-discovered routes and record prerequisites separately from actual crossings. The [automatic driver](docs/portal-gated-drive.md#january-1-native-runs) passed 17 focused tests and one uninterrupted 32-leg DX11 tour across 11 maps. All 28 target directions and four connecting crossings passed on a single worker.
- [x] Carry [one native squad death and the resulting gear](docs/squad-common-root.md#one-native-death-across-two-maps) through a verified owner checkpoint, a stock Garbage transition and cold reload. The inherited SVD stayed on the correct survivor with ten rounds and 12.94% condition. This uses a fresh receiver.
- [x] [Change one tracked squad’s owner atomically](docs/squad-common-root.md#atomic-owner-replacement-on-an-isolated-checkpoint) in an isolated world. Verify the death, PPSh-41 and owner after reopening SQLite, including refusal of both older workers.
- [x] Add [atomic ownership transfer for a complete set of tracked squads](docs/squad-world-checkpoint.md) between stopped workers. SQLite tests cover simultaneous receivers, death during verification, rollback and rejection of stale publishers. The native multi-squad run remains open.
- [x] Catalogue [stock travel requirements](docs/portal-prerequisite.md) for 124 cross-map native changers and 101 scripted sections. The 32-leg recorded tour covers 30 distinct changers. Paid, faction and story prerequisites need separate native proof.
- [x] Add a [two-squad cold recovery test](docs/squad-cohort-live.md) and check [managed backup and restore](docs/managed-squad-checkpoint-backup.md) across completed and interrupted ownership transfers. The native trial matched both three-member squads at all 14 comparison points each. The receiving worker preserved one casualty, the intact squad’s gear and ammunition, and denied both stale and independent owners. Managed backup interruption tests ran offline.
- [x] Stage the [stock Marsh–Agroprom purchase rehearsal](docs/portal-purchase.md). Require the normal 8,000 RU fare, both discoveries, and four native crossings. Live proof requires a progressed private worker.
- [x] Add a [stock trade rehearsal](docs/portal-earn.md) for the Marsh–Agroprom fare. The ordinary worker kit cannot cover the cost. Only a verified native trade quote can qualify a progressed checkpoint.
- [x] Automate an [ordinary Stalker start and trader checkpoint](docs/portal-trade-start.md) for the purchase test. Require the normal equipment budget, two stock crossings and a verified save near Sidorovich. Native verification remains open.
- [x] Link the [fresh start, ordinary trade and paid crossings](docs/portal-earn-chain.md) through verified native saves. Resolve Sidorovich by story ID. Keep purchase disabled unless the actual sale covers the fare.
- [ ] Unify the underlying ALife worlds before relying on cross-map NPC identity, squad migration, story state or durable corpses. Verify native trigger contact on remaining routes, quest gates and paired travel beyond the enabled routes.
- [x] Trace the pinned engine startup and [check native build prerequisites and graphics imports](docs/engine.md).
- [x] Compile a [pinned Monolith DX11 baseline and measure live graphics dependencies](docs/native-engine.md).
- [x] Compile and inspect the [pinned control and patched DX11 executables](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52895141426) on Windows.
- [x] Exercise [patched Monolith](docs/worker-mode.md) on Windows. Verify the engine reports steady-state scene drawing and presentation disabled, native combat, two live saves and the same corpse after process interruption.
- [x] Verify a hidden worker driving a real bandit firing cycle, injury to the exposed player and no damage to the distant teammate. Replay delayed hit rays, stale strikes and interrupted loot writes. [Combat replay](docs/combat-replay.md)
- [x] Verify simultaneous Cordon to Garbage travel and independent return in two live games with hidden workers. Confirm one process per map, duplicate login rejection and reuse of both original sessions. [Worker results](docs/worker-mode.md)
- [x] Verify [simultaneous engagements](docs/targeting.md#simultaneous-engagements) with a hidden worker. A bandit shot Alpha twice while a distant dog injured Bravo. A second run verified separate dog and boar attacks. Each client acknowledged only its own strikes. Loading still initializes DX11.
- [x] Add an opt-in [worker startup trace](docs/renderer-worker.md) that distinguishes initialization, level resource uploads, frame updates and steady rendering. Check the trace against synthetic logs and pinned engine sources.
- [x] [Trace a native worker through startup and shutdown](docs/renderer-worker.md#verification). Recovered a saved death on retry. The first recovery crashed after loading the level and needs further reproduction.
- [x] Add an opt-in [DX11 capability probe comparison](docs/worker-dx11-probe.md) and a separate [scene dispatch comparison](docs/renderer-skip.md). Control and bypass passed live combat and checkpoint restore. Bypass removed one 62 ms device check. Full device creation is still required.
- [x] [Restore the same corpse on a software DX11 worker](docs/worker-software.md#native-comparison-on-december-31). A second run with reduced precache also reached steady rendering suppression. This is still a renderer-backed Windows host.
- [x] [Compile and verify the worker artifact](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52946289163) with the optional software renderer. Launch and compare against hardware on a disposable worker when resources permit.
- [x] Add an opt-in [DX11 software worker build](docs/worker-software.md). Test the transform and startup evidence separately. WARP still uses a renderer and needs a native comparison.
- [x] Add an opt-in [worker precache comparison](docs/worker-precache.md) that retains the final device cleanup and counts intermediate draws. Live verification pending.
- [x] Add an opt-in [offscreen worker patch](docs/worker-offscreen.md) to the DX11 build. All four CI builds passed. The WARP worker completed a native save, cold restore, steady simulation and shutdown with reduced precache. It still uses D3D11 and a hidden Win32 window.
- [x] Add an opt-in [offscreen GPU fog volume bypass](docs/worker-renderer-fog.md) to the experimental worker build. Ten pinned-source and renderer tests passed and [the DX11 build succeeded](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53135480910). Live comparison remains open.
- [x] Keep the first loading frame and skip [repeated native load draws](docs/worker-load-draw.md) on request in the experimental software worker. The pinned source and log-comparison tests passed. A native build and cold restore comparison remain open.
- [x] Add a [shadow mesh allocation check](docs/worker-fast-geometry.md) to the experimental offscreen worker. Use the stock fallback to omit alternate GPU meshes on request. Confirm the memory change in native play before recommending it.
- [x] Add an optional [fixed 640 × 360 offscreen target](docs/worker-offscreen.md#fixed-offscreen-size) for simulation and test that a mismatched resize fails verification. Live memory measurements remain open.
- [x] Add a [worker memory comparison](docs/worker-footprint.md) for the verified DX11 build. Check the same native save and restore across all three WARP profiles. Live measurements remain open.
- [ ] Move the host simulation into a renderer-free runtime and support additional levels. The current host still runs a separate DX11 process.
- [x] Distinguish [new actor lifetimes](docs/migration.md#dynamic-identity-across-worker-starts) across simultaneous worker starts and retain verified saved IDs after interruption.
- [x] Add an opt-in [shared emission observer](docs/emission-coordinator.md) for stock surges and psi-storms. Two [native map workers](docs/emission-live.md) passed late admission, stale replay, observer reconnection and source shutdown. The [opt-in follower](docs/emission-follower.md) also applied both countdowns to Garbage’s native managers and passed replay and reconnect checks. Active effects, shelter and damage remain open.
- [x] Add a [two-worker clock drift test](docs/clock-drift-live.md) at zero players, including late admission and cold restart. Check the [stock clock and phase requirements](docs/emission-follower-basis.md) before following emissions. Native verification remains open.
- [ ] Assign stable IDs and authoritative lifetimes to objects, NPCs, mutants, anomalies and interactables. Synchronize level transitions and verify extended clock drift, emissions and sleeping.
- [ ] Partition active and offline simulation. Verify a world advances with zero clients, then reconcile late joins, cross-level migration and AI ownership without duplication.

## 4. Gameplay consistency · active

- [x] Replicate player health, PM fire events and downed state. Exercise Anomaly's before-death callback and verify revival on the teammate's actual health bar. Verify short reconnect recovery in [scene tests](test/scene.test.mjs).
- [x] Share a dropped box of 9×18 FMJ through Anomaly's backpack and pickup callbacks. Verify both reserve counts in the [two-game harness](harness/playtest.mjs).
- [x] Verify a [contested transfer over delayed TCP](docs/loot.md) after forced disconnect recovery and a server restart.
- [x] Restart the dedicated server with a dropped box unclaimed, transfer it once and verify both players’ FMJ reserves after restarting both native games. [Harness](docs/loadout.md)
- [x] Verify both Anomaly backpack placement paths, native menu transfers and matching object IDs on a [disposable live client](docs/stash-probe.md).
- [x] Verify [stash placement and recovery](docs/stash-world.md) using a live worker and two simulated player identities. Replaying placement after a cold restart preserves the same stash and spends one backpack in total. Player interactions remain open.
- [x] Recover a [confirmed loot transfer](docs/transfer-reference.md) after a long SQLite write lock and claimant disconnect. Replay the original receipt once. Process loss remains open.
- [x] Verify [crash recovery](docs/transfer-recovery.md) for contested pickup, direct transfer and consumption before and after SQLite commit.
- [x] [Retire one tracked native backpack and reopen its stash](docs/custody-live.md) with one total spend after retry on a trusted worker actor. Exercise the [stock dialog and transport](docs/stash-client-transport.md) with simulated native state. Separate player actors still require authoritative lot tracking.
- [x] Verify [one native stash visual](docs/stash-projection.md) in two experimental games, including Use, withdrawal, missing model and no local pickup.
- [x] [Recover a retired backpack](docs/stash-placement.md) when a process stops before the placement journal commits. Verified in the isolated bridge with simulated worker replies.
- [x] Route the [stock backpack placement dialog](docs/stash-placement.md) through the private test adapter and check denial and replay. Live custody remains open.
- [x] Verify [player-owned backpack placement recovery](docs/stash-player-placement.md) over TCP and SQLite with simulated native replies. Retire the authenticated lot once and reopen the same stash after reconnect. Separate live game and worker verification remains open.
- [x] Add a [native placement test](docs/stash-place-native.md) for a player backpack. Require the stock dialog, retirement of the exact acknowledged item, a cold stash restore and receipt recovery. The two-game Windows run passed with one native release, one creation, two distinct saves per game and one confirmation after a cold restart.
- [x] Block [interrupted loot replay](docs/loot-interrupted-delivery.md) after a transfer, drop or return to a prior owner. The SQLite reopen test interrupted a receipt between the world commit and journal completion. Delivery followed the current owner and revision. The [live restore check](docs/loot-depletion-recovery.md) also excludes consumed and already delivered lots before selecting a page of pending grants. Native in-flight grants need further checks.
- [x] Verify the [last native stash Take](docs/stash-pickup.md) against the placed backpack, recipient acknowledgement and empty box identity before permitting retirement. This is a read-only eligibility check with simulated worker observations. A [worker adapter](docs/stash-pickup-worker.md) checks the original tagged box and both stock inventories in one update. Native retirement and returning the backpack are pending.
- [ ] Exercise lethal player damage and interrupted contested transfers. Synchronize existing camps and stashes through native interactions.

- [x] Queue confirmed NPC loot for the authenticated character in SQLite and deduplicate completed deliveries. [Receipts and boundaries](docs/loot.md) and [reconnect tests](test/limits.test.mjs).
- [x] Commit native corpse grants and persistent delivery receipts together. Test single ownership, [transactional pickups and transfers](docs/inventory.md) through separate database connections.
- [x] Retire player save slots and local receipt files. Store accepted positions, downed status, recovery time and tracked item ownership on the server. [Storage checks](test/persistence.test.mjs) and [authenticated recovery](test/limits.test.mjs).
- [x] Restart a real Monolith player process from scratch and recover the same server-owned slug ammunition while the second client stays online. [Rejoin harness](harness/playtest.mjs)
- [x] Verify two scheduled saves in one running Cordon process and a final shutdown save using the [live snapshot harness](harness/live-snapshots.mjs).
- [x] Save a running native map twice, interrupt the worker before its final save and recover the same dead stalker from the live generation. [Server snapshots](docs/worker-saves.md)
- [x] Verify two real worker slots serving three different maps with occupied-map protection and restored native generations. [Capacity test](docs/zone-capacity.md)
- [x] Verify Anomaly’s wounded pose, named Use prompt and a one-dose transfer from an actual two-use medkit in two games. Confirm missing-kit feedback, observed full health and a single selected recipient. [Player interaction](docs/playtest.md#playing-together) and [targeting tests](test/live-client.test.mjs).
- [x] Record decreasing native stock against tracked server grants and verify partial ammunition, full depletion, duplicate requests and ownership conflicts in [depletion tests](test/depletion.test.mjs). Count observations still depend on the client.
- [x] Restore the [starter PM](docs/loadout.md) on a fresh game after firing, reloading and transferring rounds. Verify one pickup after owner disconnect and server restart in SQLite tests.
- [x] Deduct a [native medkit use](docs/medical.md) and restore the remaining dose after server and game restarts. Verify that the recipient retains zero kits.
- [x] Verify [one stock consumable](docs/consume-live.md) across connection loss, receipt replay, same-process recovery and cold client restart in two games.
- [x] [Confirm the online stock use path with two native games](docs/consume-live.md#online-native-result-on-december-31). One bread debit, one deferred use and no replacement after outage or fresh game process.
- [x] Verify [14 one-use food sections](docs/food-sections.md) against the stock extraction and test independent approvals, delayed counts and retries. The expanded path passed in two games with bread. The other 13 sections still need native trials.
- [x] Connect a [single-use stock bread request](docs/consume-live.md) to the normal authenticated scene and server inventory ledger. Verify denial, identity changes, retries and delayed inventory counts in automated tests.
- [x] Match [seven shotgun ammo box limits](docs/inventory.md#stock-shotgun-box-round-limits) to stock 1.5.3. Reject invalid grants without consuming the receipt, and verify a partial box after reconnect.
- [x] Check all [101 eligible stock ammo sections](docs/inventory.md#stock-ammo-box-round-limits) against inherited Anomaly box sizes. Verify that overfilled grants roll back with their receipts and that partial boxes keep their round counts.
- [x] Extend the [ordinary stock food use gate and two-client test](docs/consume-live.md) to 14 verified single-use sections. Require a stock use callback, acknowledged lot and exact debit per section. The new sequential native run is pending.
- [x] Restore mixed scene processing after the use filter hid unrelated updates. The [Lua regression](test/mixed-scene.test.mjs) feeds a real bridge packet to the client with and without a food offer. It checks downing, weapon, outfit, injury, population, ammo drops and corpse contents. Two pre-fix DX11 runs received zero HP but found no wounded pose. CoP and Monolith keep ActorUse separate from CInventory::Eat, and xrRazom handles peer wounds separately in xrr_wounded.cpp. Keep food filtering local to the [use handler](docs/consume-live.md).
- [x] Add an isolated [three-portion MRE test](docs/food-portions.md) with server debits and stock callbacks. The pilot requires a single owned item. Cold native restoration, splitting and merging need independent verification.
- [ ] Reconcile use, loss and consumption of all native gear against server ownership. Keep personal game saves out of the multiplayer lifecycle.
- [x] Inspect real corpse contents and contest one selected stock item in two games with a single acknowledged receipt. [Loot checks](docs/loot.md)
- [x] Share the stock panel across corpse types, show the bound Search body prompt and stabilize small corpse movements for viewers and loot checks. [Evidence and limits](docs/loot.md#search-prompt-and-corpse-position)
- [x] Exercise transactional storage and withdrawal of owned items against an [isolated container ledger](docs/containers.md). Native stash interactions remain unwired.
- [x] Test the [stash request adapter](docs/stash-world.md) with trusted sessions and a verified backpack.
- [x] Connect the [opt-in server handler](docs/stash-network.md) and [client bridge](docs/stash-bridge.md) over TLS. Verify a lost response and a reconnect create only one stash in SQLite. This test uses simulated game and worker mailboxes. Native custody and projection are still required before enabling the feature.
- [x] Wire [stock stash Use and a read-only inventory panel](docs/stash-view-use.md) into the private custom launcher and script. The [paired Use probe](docs/stash-use-live.md) passed 75 checks on two freshly installed DX11 games, including the same empty stash and reconnect cleanup. Nonempty contents and item transfers remain open.
- [x] Reserve a [single existing stock stash lot](docs/stash-claim.md) for an authenticated player and require native removal and a matching checkpoint before credit. The [live Cordon worker trial](docs/stash-claim-worker.md) passed interrupted bandage withdrawal, single credit and cold restore. A [network delivery fixture](docs/stash-claim-delivery.md) also verified a reconnect and acknowledgement for the original lot. An opt-in [stock double-click gesture](docs/stash-take-client.md) passed Lua and bridge checks. The [paired take harness](docs/stash-take-pair.md#two-real-games-on-january-1) passed twice with different winners, one native bandage increase, no change to the rival inventory and no stale view after restart.
- [x] Verify [nearby stash discovery and read-only contents](docs/stash-view.md) against server geometry and the item ledger with simulated worker replies. The bound Use action and stock menu still need end-to-end integration.
- [x] Exercise an isolated [pending receipt journal](docs/receipt-journal.md) across process exit and commit retries. Worker recovery now checks a sealed shutdown save. Abrupt failure remains open.
- [x] [Back up and restore a sealed receipt world](docs/managed-receipt-backup.md), including both sidecar databases, retained replies and native save pairs. Verified packaged parser paths and recovery fixtures. Fixture restores rebind the original squad world to the new worker directory and reject conflicting identities or in-flight ownership transfers. A [native restore into a fresh directory](docs/managed-receipt-backup-live.md) preserved the same three stock members, commander and squad world with automatic enrollment off.
- [x] [Force controller crashes during loot transfers](docs/receipt-crash.md) with real SQLite and simulated checkpoints. Verify that incomplete replies block duplicate grants during play, recovery and backup. Native process failure during a transfer remains open.
- [x] Connect [receipt recovery to dedicated startup and shutdown](docs/managed-receipts.md) on opt-in fresh worlds. All 25 dedicated and receipt tests passed. Unverified boots block rather than risk duplicate loot.
- [x] Exercise an opt-in [receipt journal in the simulation mailbox](docs/receipt-journal.md). [Managed startup recovery](docs/receipt-journal.md#managed-persistent-startup) now verifies a matching shutdown checkpoint before crediting a claimant. A matching refusal before native item release now clears the reservation without credit. Abrupt loss after release still needs reconciliation.
- [ ] Implement the remaining native inventory integration for equipment, containers, pickups, drops and transfers. Race two clients for the same item and test disconnects mid-transfer.
- [x] Gate PM damage on matching magazine evidence and exercise delayed observations, replay rejection and reloads. [Shot policy](docs/shot-policy.md)
- [x] Require magazine evidence and compatible reserve counts across weapon sections. [Policy tests](test/scene.test.mjs)
- [x] Check [static shot obstruction](docs/geometry.md) through floors, roofs and slopes in both directions, and preserve the movement checks. Validate indexing on all 24 surface maps.
- [x] Preserve the original server contact through magazine confirmation and delayed dispatch. Check a moving target and nine rejection cases with the [shot timing harness](docs/shot-timing.md).
- [x] [Compare rendered aim with server decisions](docs/shot-rewind.md) for moving targets in five modeled latency profiles. A fixed time offset still credited 16 of 23 deliberate misses in one profile. Keep it out of live combat.
- [x] [Replay the poses sent for a single connection](docs/shot-revisions.md). Across five modeled profiles, the prototype accepted 89 of 115 centered shots and zero of 230 deliberate misses. The live client lacks a verified timing window and applied scene sequence.
- [x] Add an opt-in [native shot timing observer](docs/shot-revision-probe.md#paired-game-test) to the two-game lethal trial. Verify the staging, timing and replay restrictions in isolation. Paired live confirmation remains open.
- [x] Compare [original contacts and sampled two-frame presentations](docs/shot-revision-evaluation.md) in the private harness. The evaluator uses the client Lua renderer offline and leaves damage unchanged. Relocation now retains the observer. Verification starts from the first applied scene, with strict checks on every subsequent pair. A complete paired capture remains open.
- [ ] Validate weapon use, ammunition, damage, hazards, healing, death and corpse state on the server. Test simultaneous hits and latency compensation.
- [x] Add a [read-only task probe](docs/progression.md) for Fanatic’s tutorial with Lua and log tests. Native validation remains open.
- [x] Confirm the [Fanatic tutorial acceptance callbacks](docs/progression.md) in a real isolated Cordon worker with a separate observer for Lua status, native task state and story flags.
- [x] Verify [owner-specific tutorial state](docs/progression.md#character-bound-acceptance-and-reconnect) across a server restart with SQLite and two TCP logins. Native checkpoint recovery is verified below. The in-game PDA display remains a separate check.
- [x] Pass [native checkpoint and character recovery](docs/progression-recovery.md) across two Cordon boots and two TCP logins. Only the owner retained the task and no acceptance effects replayed.
- [x] Pass the [native stock PDA marker check](docs/task-display.md) with a restored Cordon worker, one receiving game and a second TCP login. Verify owner-only delivery and removal on expiry. Visual hover checks remain open.
- [x] Add the server record and observer for [Fanatic’s first post-boar dialogue](docs/progression-boars.md). Verify the original character owns the acceptance and require both the dialogue callback and stock PDA change. Eighteen progression tests passed. Native step verification is pending.
- [x] Add an [unattended Fanatic dialogue test](docs/progression-boars-live.md) that uses the native dialogue engine and preserves stock conditions. Verify the test driver and refusal cases offline. Two hidden DX11 boots passed acceptance, restore, three scripted native boar deaths, return dialogue and the next PDA objective. SQLite kept progress with the owner and rejected replay. The harness filters the stock replies to automate selection.
- [x] Add a [stock anomaly lesson test](docs/progression-anomaly-live.md) that resumes Fanatic’s post-boar checkpoint and checks for the new PDA step and Medusa after restart. The native visit and dialogue advanced the stock PDA from step 4 to 5 and then 9. The same Medusa and task survived a second boot.
- [ ] Synchronize world interactions, dialogue and baseline progression. Test conflicts and resynchronization after a client reload.

## 5. Persistence, operations and mod contracts · active

- [x] Build [native UI helpers](docs/native-ui.md) and a searchable [in-game owner dialog](docs/owner-ui.md). Test native rendering, player and item filtering, changing a mode, receiving a weapon and closing the dialog. Keep administrative authority local.

- [x] Package a configurable F8 [host dashboard](docs/admin-overlay.md) for the local Windows server owner. Use its online roster for [God mode, noclip and searchable stock items](docs/playtest-powers.md). Real game automation verified hit protection, protection from ongoing health loss, flight and inventory readback. The [player feedback checks](docs/player-feedback.md) cover breathing, protection, the teammate HUD and basic rifle attachments. Both [stock lights](docs/admin-items.md#lights-in-065) passed native inventory readback. The [returning-player regression](docs/owner-ui.md#returning-players-and-readiness) now exercises F8 after a saved loadout and after a forced equipment stall.
- [ ] Check overlay focus during internet play and exercise wall crossings with different collision shapes.

- [x] Add consistent SQLite backup and guarded restore, opt-in local metrics and audit logging, and live access revocation.
- [x] Register versioned module contracts, explicit query and command metadata, dependency ordering and transactional migrations. [Neutral contract tests](test/module-contracts.test.mjs) run without enabling the server-specific prototypes.

- [x] Migrate legacy worlds, recover committed state after a writer crash and restore populated backups. The [recovery test](test/backup.test.mjs) checks both characters, their positions, the world ID, entity counts and the legacy balance.
- [x] Add opt-in [local operator controls](docs/admin.md) and [admission and abuse tests](test/limits.test.mjs).
- [x] Test ban, unban, status, restart, stop and audit completion through [separate operator and server processes](test/cli-admin.test.mjs). Include committed worker saves in [offline backups](docs/backups.md).
- [x] Restrict local status and moderation channels to their assigned commands. Exercise role forgery and owner-only commands in [operator tests](test/admin.test.mjs).
- [x] Add an optional [bounded server supervisor](docs/supervisor.md) and verify clean stop and restart behavior with [process tests](test/supervisor.test.mjs).
- [x] Recover two authenticated bridge clients after an abrupt dedicated server exit and verify persistent IDs and positions. [Supervisor integration](harness/supervised.mjs)
- [x] Verify [supervised recovery with two live Monolith players](docs/game-supervised.md) following a forced dedicated process exit.
- [x] Test a bounded shutdown grace only for a matching [completed save receipt](docs/worker-saves.md). Require clean exit and verified files before publishing a generation.
- [x] Verify [automatic recovery after native worker loss](docs/worker-crash.md#native-result) from the last scheduled snapshot, including the same tagged three-member squad.
- [x] Test [delegated OS accounts](docs/delegated-os.md) under three distinct Linux user IDs. The owner, moderator and observer controls passed on [GitHub Actions](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52941980881). Windows account ACLs still need independent verification.
- [x] Add [versioned lifecycle events and private module settings](docs/modules.md) on main after 0.4. Verify a [separate example](examples/visits.mjs) upgrading from schema 1 to 2, stable character IDs, observer rollback and failure reports on a [dedicated server](test/dedicated.test.mjs). The signed 0.4 playtest remains unchanged.

## 6. Scale and release · active

- [x] Publish [0.6.1](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.1-playtest.1), verify cold DX11 startup and automatic cleanup, run 110 paired checks and verify GitHub upgrades from both 0.3 and 0.6.0.

- [x] Publish the [0.6 Windows prerelease](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.0-playtest.1), verify a signed update from 0.3 via GitHub, check a separate private host migration and pass 113 paired checks. [Results and limits](docs/releases.md)

- [x] Exercise 32 loopback connections against live Cordon population snapshots. [Load harness and results](docs/population-load.md).
- [x] Measure rendering of 47 moving peers and verify their removal in [one real Monolith client](docs/crowd.md).
- [x] [Run two real Monolith clients alongside six simulated peers](docs/mixed-soak.md#live-two-client-results). Measure frame intervals and NPC holds, churn individual connections and recover the entire cohort from a shared outage.
- [x] Run the [native resource preflight](docs/native-resources.md) on Windows against the running worker and separate system and test volumes.
- [x] Repeat a [125-minute native Cordon soak](docs/soak.md#065-repeat-on-december-31) at 64 synthetic connections. Both phases averaged 19.94 Hz with no stream failures. See the latency outliers before choosing a capacity.
- [x] [Record per-process CPU and memory](docs/native-usage.md) alongside the paired crowd test, separating worker restarts and preserving incomplete intervals. New Lua heap telemetry awaits native verification.
- [ ] Measure CPU, memory, bandwidth, tick latency and client frame time across spread-out and crowded populations with real world simulation enabled. Establish an initial supported population from measured budgets.
- [x] Add a [bounded soak harness](docs/soak.md) for simulated movement, churn, stalled readers, mixed replication and telemetry.
- [x] Complete a [two-hour local host run](docs/soak.md#two-hour-local-host-run) with 64 synthetic connections and one real simulation. Both hours finished with zero stream failures. Investigate 52 tick overruns.
- [x] [Recover 32 connections](docs/mixed-soak.md#short-32-connection-test) from a shared outage and dedicated restart with two real clients in a 90-second run.
- [x] [Rehearse mixed travel](docs/mixed-travel.md) with 32 connections, two real games, two native maps, a shared outage and a dedicated restart. All 27 checks passed.
- [x] [Complete a protected reconnect and map travel rehearsal](docs/mixed-soak.md#protected-native-follow-up). Both native games split, met in Garbage and reunited in Cordon after the 32-connection drop and restart. All 27 checks passed.
- [x] [Reproduce client memory growth with only visible attachments](docs/native-usage.md#isolating-growth-on-december-31) in a real DX11 game with no synthetic peers. Hiding those same models stopped growth during the control.
- [x] [Bound attachment matrix lifetime](docs/native-usage.md#experimental-packet-ownership) in the experimental Monolith client. The 30-peer five-minute check peaked 2.06 MiB above the start of movement, with a 17 ms p95 callback interval.
- [x] [Pass 80 Cordon playtest checks](docs/mixed-soak.md#december-31-patched-client-repeats) with a fresh optional client installation and a second native game. Both tracked four moving NPCs with a longest measured hold of 50 ms during sustained motion. A separate border run passed travel but lacked compact NPC poses.
- [x] Reduce initial texture memory for fresh dedicated worker profiles with the [stock texture LOD setting](docs/mixed-soak.md). Verify the launcher and operator overrides are unchanged.
- [x] Verify the [client memory fix through restart and final travel](docs/mixed-soak.md#january-1-mixed-endurance-pass). All 25 checks passed in 125 minutes at 32 connections. The two DX11 clients grew by 38 and 64 MiB, with both observers protected from damage.
- [x] Complete a [mixed two-hour run](docs/mixed-soak.md#january-1-mixed-endurance-pass) with map travel, an outage and a coordinated restart. Record build fingerprints and timings.
- [x] [Terminate a disposable dedicated controller](docs/mixed-crash.md) with 32 synthetic TLS clients. Recover committed characters and positions and reject the wrong world. This trial excludes native processes.
- [x] Add opt-in [tick timing by phase](docs/tick-phases.md) for SQLite checkpoints, clock forwarding, replication and late starts. Verify a controlled 70 ms stall appears in both local statistics and the stopped server report.
- [x] Pass a [native abrupt controller restart](docs/mixed-hard-stop.md) in a three-minute pilot. Two live games and 30 simulated participants resumed the correct server checkpoints in 30.34 seconds. The worker processes saved normally.
- [x] Compare [client gaps and slow server ticks](docs/mixed-stalls.md) in the completed 125-minute run. Both long client intervals overlapped a reporting gap during reconnect churn. The 242.64 ms tick appeared later. The original trace cannot identify its cause.
- [x] Repeat the [125-minute test with abrupt controller failure](docs/mixed-hard-stop.md#125-minute-windows-run). Both native clients and 30 simulated players recovered exact saved state in 30.54 seconds. No tick overruns occurred. The largest game update intervals were 902 and 874 ms.
- [x] Add a [simultaneous worker and controller crash trial](docs/mixed-worker-crash.md). The harness checks durable saves, fresh worker identities, original squads and rejoined players. Both real map workers and the controller were killed without final saves. Both three-member squads recovered. All eight simulated peers rejoined with the same characters and positions and sent new moves.
- [ ] Diagnose the intermittent long frame gaps and late callbacks under mixed load. The earlier 242.64 ms overrun remains unattributed.
- [x] Publish [0.4 Windows packages](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.4.0-playtest.1), [build instructions, compatibility and rollback](docs/releases.md). Verify fresh private provisioning, a staged legacy world upgrade, a signed 0.3 launcher update and two-client recovery with optional gameplay modules off.

- [x] Verify [0.5 Windows packages](docs/releases.md#two-client-results) in two Monolith processes. All 56 private invite checks and 60 local directory checks passed. Verify a signed update from 0.4 and a private host migration on a copy.

Only after these gates pass should server-specific gameplay development resume. Keep those extensions independently selectable and releasable.
