# Private native clock gate for emission following

The existing Cordon-to-Garbage follower can apply both stock countdowns. This companion adds native clock and phase evidence for active admission. The source and follower each report the ALife calendar, effective time factor, configured idle factor and both stock manager states. The reports are bound to the worker's boot epoch, level and a private probe lease. The host link uses the exact fresh sample from the existing authority observer, and a duplicate active sample cannot refresh admission.

An active start requires the same native calendar date, local and source sample clocks within 20 game seconds, and the source sample and authority timestamp within eight game seconds. All three observations must fall in the first 20 game seconds of the same active event. Only one source hazard may be active and both follower managers must be idle. Both games must agree on the configured idle rate. The source must already be at the stock hazard rate of 10 while the idle follower is still at its normal rate. The original stock start owns the rate transition and all gameplay effects. The companion reads clocks and never changes them.

The follower's Lua probe restores the surge condition-list check that stock `CSurgeManager:update` normally performs before calling `start`. It also gates on actor readiness, stock map eligibility, the arena veto, idle managers, and the absence of a pending stock time-forward transition. The probe only sets `flags.allow` to false. It leaves the stock options, other callbacks, scheduling, weather effects and finish logic in place. The observer source retains its autonomous stock scheduling.

## Run the hidden-worker check

Use a stopped stock-compatible Game under `.local` and a new run directory with an existing physical parent. The command uses the existing private worker bootstrap and runs the paired idle schedule, replay, source loss and reattach checks. It records the native clock comparison alongside the follower receipts. It refuses to forward an active hazard during the run.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/emission-follower-basis.mjs --live .local/source/Game .local/emission-follower-basis-run
```

Look for `emission-follower-basis.json` and the existing `emission-follower-live.json` in the run directory. A blocked clock comparison is recorded as evidence while the idle countdown test can still pass. Add `--require-aligned` to require at least one naturally aligned pair. Separate boot calendars can differ. The runner leaves those clocks alone, publishes no fabricated active frame, and keeps the ordinary launcher and server startup paths separate.

`guardEmissionFollowerLink` can admit a fresh naturally active observation when its caller explicitly selects `allowActive: true`, supplies the trusted observer witness and scopes both probe readers. That option is covered by fixtures and is absent from the live command. Native active effects and shelter remain unverified. An active follow-up also needs worker clocks aligned before the stock event arrives. [Existing native follower results](emission-follower.md) · [Authority observer](emission-coordinator.md) · [Worker clock limits](worker-clock.md)

## January 1 two-worker result

With stock clocks running independently, Garbage applied and read back both idle Cordon countdowns. Replay added no start. Source loss withheld new events, and reattaching to the same authority boot restored both schedules. All four complete native clock comparisons refused active admission. Cordon led Garbage by 132.20 to 132.45 game seconds. Two more samples lacked a complete pair. The trial had no active hazards.

This run is separate from the [zero-player clock trial](clock-drift-live.md), which enabled bounded clock alignment. The follower still needs a live trial with aligned native clocks before any active event can be verified.

## Reference decisions

- CoP PvP `game_sv_base.cpp::net_Export_GameTime` publishes game and environment clocks with their rates. `game_cl_base.cpp::net_import_GameTime` installs both and invalidates the environment after a backward correction. This is one match clock. ZoneM's two ALife processes first prove a comparable clock and rate before accepting a hazard phase. [Pinned references](references.md)
- xrRazom `xrr_rpc_world.cpp::handle_emission` decodes the host hazard state and `XrrEmissionWire` distinguishes its running anchor from the recurring schedule. `xrr_patch_weather.script::sched_peer_tick` preserves host countdowns around local stock updates. ZoneM retains that split and adds a start gate for separately owned map simulations. [Pinned references](references.md)
- Monolith `xr_time.cpp::get_time_struct`, `xrTime::get` and `xrTime::diffSec` expose the native calendar and elapsed time. `level_script.cpp` exports the level rate and weather controls. The extracted Anomaly `CSurgeManager::update` checks its `condlist` before starting, while both stock `start` methods check map eligibility, option state, callbacks and the arena flag. Their stock starts set the hazard rate to 10. The companion reads the same clock and retains those vetoes without copying the stock implementation. [Pinned references](references.md)

```powershell
node --test --test-concurrency=1 test/emission-follower-basis.test.mjs test/emission-follower.test.mjs test/emission-coordinator.test.mjs test/emission-live.test.mjs test/worker-clock.test.mjs test/zones.test.mjs
```

The tests cover strict boot and lease framing, impossible dates, date and rate divergence, overlapping or late phases, stale and duplicate authority observations, the stock condition-list callback, and the existing follower and worker-clock paths. The new Lua tests use engine fixtures. No live game was launched. Recheck the pinned references on follow-up and keep game assets, native saves and run reports outside Git. [Development workflow](../AGENTS.md)
