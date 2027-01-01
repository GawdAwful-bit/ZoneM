# Authoritative emission and psi-storm observations

One nominated disposable map worker supplies the stock surge and psi-storm state. The coordinator makes the same snapshot available to the configured maps. Each snapshot contains the source level and worker epoch, native calendar, active flags, active start anchors, and both countdown anchors and delays. An idle manager still has a countdown. All dates are native calendar components, including milliseconds, and all countdown delays are stock game seconds.

The observer reads the existing `SurgeManager` and `PsiStormManager` singletons after their stock initialization and first update. It samples through the actor update callback at most once per second in a running clock interval. That limit governs mailbox reads and writes. Stock Anomaly still owns the scheduling, duration, effects and finish behavior. Both managers must be ready on a stock-eligible source map before a snapshot is reported.

## Wire a disposable host

1. Provision the source worker normally. On its disposable root call `stageWorkerEmissionObserver(workerGame, { disposable: true })` before startup. Keep the returned cleanup callback for after the worker exits. No follower map requires this overlay.
2. Start the nominated stock worker and acquire its observer only after `worker-epoch.txt` and `worker-level.txt` exist. Keep that worker running while its maps use the observed state. The observer uses an exclusive flag with the native boot epoch and a fresh lease. Every sample must echo both values and the source level. A second observer cannot take over the same mailbox while the first flag exists.
3. Read the observer from the existing private world update that already calls `syncClock`. No extra event scheduler is required. Read a full view on map admission and after source revisions change. The scope of a revision is one coordinator instance. Active event identity comes from the native type and start anchor, so repeated snapshots and a restored copy of the same event do not imply another start.
4. Detach the source and close its observer before stopping or replacing it. Attach the replacement explicitly for the nominated level with a new observer. Persist native saves through the existing stock worker path if the source needs continuity. The coordinator does not merge independent worker schedules or elect a replacement from another map.

```js
const unstage = stageWorkerEmissionObserver(cordonGame, { disposable: true });
// Use the host's existing provisioned-worker startup.
const nativeWorker = await startWorker(cordonGame, { level: 'l01_escape', persist: true });
const source = openWorkerEmissionObserver(nativeWorker, {
  disposable: true, level: 'l01_escape',
});
const coordinator = createEmissionCoordinator({
  enabled: true, sourceLevel: 'l01_escape', levels: ['l01_escape', 'l02_garbage'],
});
const detach = coordinator.attachSource(source);

// Existing world-update callback and recipient lookup.
coordinator.poll();
const garbageObservation = coordinator.view('l02_garbage');

// During host teardown.
detach();
source.close();
await nativeWorker.stop();
unstage();
```

An explicit unavailable report, lost worker identity or detached source invalidates its view. A repeated sample cannot refresh the coordinator's four-second default freshness window. The observer also rejects files whose modification age exceeds its four-second default, including an unread sample retained while the host was stalled. The age limits are configurable as `maxAgeMs` and `maxFileAgeMs`. An unavailable view proves neither idle state nor an event end. The next complete observation supplies both managers again.

Only the armed worker script writes `emission-observation.txt`. A complete frame ends with `END` and has a strictly increasing sequence within its lease. The reader ignores incomplete frames and samples for a retired epoch, lease or level. Closing removes the owned flag and leaves the latest native observation for disposable diagnostics.

## Reference decisions

- CoP PvP `game_sv_base.cpp::net_Export_GameTime` writes game and environment times and rates. `game_cl_base.cpp::net_import_GameTime` sets them and invalidates environment state after a backwards correction. This provides one match clock and no Anomaly hazard-manager replication. ZoneM follows the single-source rule across separately hosted ALife processes. [Pinned references](references.md)
- xrRazom `xrr_patch_weather.script::sched_host_push` detects actual manager countdown writes. `xrr_collect_emission_state` includes both managers at join, including their idle schedules. `xrr_emission_wire.h::XrrEmissionWire` sends the active anchor separately from the countdown. `xrr_join_sync.cpp::emission` sends after time sync, and `xrr_rpc_world.cpp::handle_emission` calls `OnEmissionPsy`. The peer wraps autonomous scheduling and still lets local stock effects finish. The ZoneM coordinator makes an equivalent full observation available on each map. [Pinned references](references.md)
- Pinned Monolith `xr_time.cpp::get_time_struct` reads the ALife clock when available, and `xrTime::get` decomposes it with the native calendar. `level_script.cpp` exports the clock and weather effects. Extracted Anomaly `surge_manager.script::main_loop` advances both managers. Their `update`, save and load paths retain `started`, `inited_time`, the last schedule anchor, and `_delta`. `level_weathers.script` derives map eligibility from the stock AtmosFear configuration. ZoneM observes those fields and keeps the current minute-of-day clock path separate. [Pinned references](references.md) · [Worker clock](worker-clock.md)

## Verification and remaining integration

`node --test test/emission-coordinator.test.mjs test/worker-clock.test.mjs test/zones.test.mjs` passed 14 focused tests. The actual Lua observer ran against stock-shaped manager fixtures and disposable worker mailboxes. The tests cover readiness, active and idle anchors, native schedule changes, two map views, late observation, malformed frames, stale files, expiry, and explicit source replacement. The regressions cover the existing clock and zone lifecycle.

Main startup still needs to provision this optional observer, pass its state through the normal authenticated world and zone admission, and wire stock follower managers on every downstream worker or client that can apply weather effects. A follower needs the same native date and rate basis before using an active anchor. It must gate autonomous hazard starts while managed, respect stock level eligibility, use stock phase and finish behavior, and keep ordinary weather changes from masking a native effect. An idle or unavailable feed must not invent a countdown or a finish transition. No production or client startup path changed. No native game was launched here, so simultaneous effects, shelter and damage across maps remain unverified.

Before fixes or live runs, recheck both multiplayer references and pinned Monolith under [AGENTS.md](../AGENTS.md). Keep extracted scripts, game assets, and private worker saves out of Git. This adapter uses stock APIs and contains no copied upstream source.
