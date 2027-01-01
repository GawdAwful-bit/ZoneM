# Disposable stock emission follower

A managed worker applies the observed Cordon countdowns to Garbage's stock surge and psi-storm managers. The run uses one fresh worker for each map. A private boot flag binds the follower to its local worker epoch, a fresh lease and one distinct source epoch. The follower latches managed mode at startup. Ordinary worker startup does not stage the overlay or write its flag.

## Run the native check

Use a stopped compatible Anomaly Game under the workspace's `.local` and a new output directory there.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/emission-follower-live.mjs --live .local/source/Game .local/emission-follower-run
```

The runner provisions both workers and takes an ordinary checkpoint in each fresh game to initialize the stock managers. Cordon publishes the [native observer](emission-coordinator.md) frame. Garbage reads the authoritative pair of schedules and reports the actual manager anchors, delays and starts. The runner requires both schedules to match, repeats the snapshot and checks that the native start counts do not increase, sends explicit unavailability, and restores the feed through a new Cordon observer lease. The run keeps both private roots, checkpoints and the report in `emission-follower-live.json`. Started workers are stopped and owned overlays are removed after successful shutdown.

## Attach to a disposable worker

Call `prepareWorkerEmissionFollower(freshGame, { enabled: true, disposable: true, level, source })` on a provisioned follower with no appdata. Pass its `authorizeBoot` callback to the ordinary `startWorker` call. This creates the private flag after the worker publishes its boot epoch and before the child launches.

Call `connect(worker)` on the returned preparation once the worker is running. Publish a fresh view from `createEmissionCoordinator` with `channel.publish(view)` and read the corresponding acknowledgement with `channel.report(sequence)`. The caller owns the authenticated source admission and only forwards fresh snapshots from its configured boot. A source epoch change requires a fresh managed follower. Close the preparation after the worker stops. The fixture can accept a replacement observer lease for the same source process.

## Native behavior and limits

The follower writes the source's `last_surge_time`, `last_psi_storm_time` and `_delta` to the two initialized stock instances. The class wrappers block autonomous starts and schedule redraws for the managed boot. The stock manager tick remains the only gameplay update. Its original finish and effects run for an admitted event, and schedule anchoring prevents stock finish or skip from replacing the host countdown.

A new start requires a fresh, in-order frame, one active hazard, both stock instances ready and idle in an eligible map, and agreement between the source and local ALife clocks. The adapter allows only the first 20 game seconds of the source event and makes one attempt for each increasing start anchor. It calls the original stock start, leaving option checks and level vetoes in effect, then sets the admitted phase from the source. Older phases, skewed dates, overlapping active hazards, lost feeds and actor reloads cannot authorize new damage. The follower never runs an extra manager update. These are guards against duplicate events on the separate disposable map worker. The fixture is not a player-replica adapter for NPCs or players driven by another simulation.

A ready frame expires after four seconds before admission. Unavailable or missing frames cannot start anything because starts are considered only on new fresh authority frames. An already-admitted event keeps its stock finish. The follower changes neither the world calendar nor the ordinary weather cycle and does not replay a hazard after a mid-event join. The native harness can pass on two idle schedules. Full native phase and damage verification still needs a naturally aligned active event in both games. A normal cross-map integration would also need authenticated distribution and an explicit clock-basis policy.

## References and evidence

- CoP exports and imports the match's game and environment time through `game_sv_base.cpp::net_Export_GameTime` and `game_cl_base.cpp::net_import_GameTime`. It carries no Anomaly hazard managers. ZoneM requires one authority and checks clocks before handing a phase to a separate ALife game. [Pinned references](references.md)
- xrRazom `xrr_patch_weather.script::sched_peer_tick` preserves the host's anchors around stock updates and `xrr_apply_emission` starts through native managers and leaves finish local. The `xrr_emission_wire.h` contract carries current state and schedule separately. `hold_npc_sweep` also suppresses sweeps over peer mirrors. This fixture targets a separate map-owning worker with its own native actors and admits each source event once. [Pinned references](references.md)
- Pinned Monolith `xr_time.cpp::xrTime::set` and `diffSec` give the native phase comparison. The extracted `CSurgeManager::start/update/end_surge` and `CPsiStormManager::start/update/finish` own vetoes, timing, damage and cleanup. Their save hooks prepare the initial state on fresh workers. [Pinned references](references.md) · [Two-map observation run](emission-live.md)

Run `node --test test/emission-follower.test.mjs test/emission-live.test.mjs test/emission-coordinator.test.mjs test/worker-clock.test.mjs test/zones.test.mjs`. The focused tests exercise the real mailbox publisher and actual follower Lua against stock-shaped manager fixtures. They cover exact paired schedule readback, one guarded start, native tick ownership, replay after stock finish, date skew, overlap, expired commands, unknown state, reload and isolated harness cleanup. The separate live DX11 trial passed with Cordon and Garbage. Both follower managers read back the exact authority countdowns. Replaying a snapshot did not add a start. Detaching the source withheld new starts, and a fresh lease restored both schedules. The run observed idle schedules. Active hazard effects, shelter and player damage still need live confirmation.

Recheck both multiplayer references, pinned Monolith and the extracted stock paths before follow-ups under [AGENTS.md](../AGENTS.md). Keep game assets and observer evidence out of Git.
