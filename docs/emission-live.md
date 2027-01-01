# Disposable two-map emission run

Run from the ZoneM workspace with a stopped, compatible Anomaly Game under `.local` and a new disposable output directory. The run provisions separate Cordon and Garbage workers through the existing stock worker helper. Only their private process mailboxes and checkpoints are used.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/emission-live.mjs --live .local/source/Game .local/emission-live-run
```

The harness starts Cordon first, waits for two native population updates, and takes one ordinary worker checkpoint. The extracted surge and psi-storm `save_state` hooks initialize fresh manager state on their first save. The harness then waits for two complete emission observations with an advancing native calendar. Garbage starts later and follows the same bootstrap. Before any disconnection tests, the coordinator returns the current Cordon authority to the Garbage view and the harness observes independent advancing Garbage samples.

The runner holds one genuine Cordon sample at the coordinator input for the freshness test. It keeps reading both real worker feeds and checks that they advance while the coordinator rejects the held sample as stale. Garbage never replaces Cordon as the source. Returning the original feed restores both views. Closing its observer invalidates both views with both processes still alive. A new observer then obtains a new lease on the same Cordon process and reads its current state. The harness stops Cordon using the ordinary worker shutdown, checks that its observer detects detachment, and waits for a newer native Garbage sample before stopping Garbage.

The run uses no client, network service, gameplay commands or hazard scheduling controls. Idle managers can pass by publishing both stock schedules and an advancing native calendar. Read `emission-live.json` in the destination for the worker epochs, observations, checkpoint stems, authority revisions and cleanup status. The native checkpoints and output mailboxes stay in the run directory. A started worker is stopped on failure or cancellation. A worker overlay is removed after that worker stops successfully.

## Reference decisions and verification

- CoP's `game_sv_base.cpp::net_Export_GameTime` and `game_cl_base.cpp::net_import_GameTime` use one authoritative game and environment clock on initial import and later updates. The fixture checks one source across two ZoneM map workers, including a late read, without introducing a second native authority. [Pinned references](references.md)
- xrRazom's `xrr_join_sync.cpp::emission` sends both hazard states and countdowns after time sync to a late peer. `xrr_patch_weather.script::sched_host_push` observes native schedule changes and `OnEmissionPsy` applies authority on peers. The harness checks observation join and recovery. Follower application remains separate. [Pinned references](references.md) · [Coordinator](emission-coordinator.md)
- Pinned Monolith's `xr_time.cpp::get_time_struct` and `xrTime::get` expose the native ALife calendar used here. Stock `surge_manager.script::save_state` and `psi_storm_manager.script::save_state` initialize fresh manager data before their subsequent update loops. The bootstrap uses the normal worker snapshot so each new game supplies an initialized stock observation. [Pinned references](references.md)

Run `node --test test/emission-live.test.mjs test/emission-coordinator.test.mjs test/worker-clock.test.mjs test/zones.test.mjs`. The fixture tests use actual disposable worker mailboxes and the coordinator against simulated workers, covering replay expiry, explicit detachment, a new observer, source exit and partial-start cleanup. The Lua observer itself is covered by the coordinator fixture. The separate native Windows run passed on two DX11 workers. Garbage entered after Cordon and received its current stock schedules. Repeated frames expired while both workers kept advancing. Closing the source observer revoked both views. Reattaching on the same boot restored them. Once Cordon exited, Garbage continued publishing its own native feed without taking authority. This checks the coordinator. Applying follower effects, shelter and damage still requires live evidence.

Recheck the three references and the stock scripts before fixes and follow-up runs under [AGENTS.md](../AGENTS.md). Keep worker roots, checkpoints and evidence outside Git.
