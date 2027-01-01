# Hidden Cordon and Garbage clock trial

Run this on Windows with the repository's `dedicated/WorkerWindow.exe` helper, Node 24 and a closed, disposable stock `Game` directory. Pick a new output directory whose parent already exists. A source and output on the same volume let standard worker provisioning hard-link the large stock archives. Leave `ZONEM_SHOW_WORKER` unset and keep the trial output, including native saves, outside tracked files.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/clock-drift-live.mjs --live --hidden --source E:\fixtures\Game --root E:\fixtures\clock-drift-01 --observe-date
```

For a longer run, select another new root and extend the paired windows. To require a naturally occurring factor release, add `--require-stale-release`.

```powershell
node harness/clock-drift-live.mjs --live --hidden --source E:\fixtures\Game --root E:\fixtures\clock-drift-long --observe-date --late-seconds 75 --settle-seconds 120 --steady-seconds 900 --after-seconds 900 --stale-seconds 12 --slow-wait-seconds 90 --resume-seconds 20 --max-drift 2
```

## What the trial measures

The harness runs the production `startServer` tick and SQLite world store. Its scoped import replaces the TCP listener with an in-process stub. It binds no port, loads no existing profile and attaches no clients. The production clock fans out to both real worker adapters on the usual two-second checkpoint cadence. Both processes have their own native ALife and save directory. The shared SQLite world ID, epoch, advancing minute and zero character count are recorded in `report.json`.

Cordon receives the advancing clock for 45 seconds before Garbage is started. The default plan then measures the two steady windows and their transitions.

| Interval | Default | Evidence |
| --- | ---: | --- |
| Late join warmup | 120 s | Ordinary fresh worker guard and first native target receipts |
| Joined | 120 s | Cordon and Garbage acknowledge the same server fanout |
| Garbage cold transition and warmup | 120 s warmup | Clean shutdown, native and Marshal save, Cordon progress, new epoch, retired epoch rejected |
| After cold load | 120 s | Same paired measurements with fresh catch-up disabled on the loaded worker |
| Stale feed and resumption | Up to 25 s looking for native slowdown, 10 s held, 15 s resumed | Target remains unchanged through stale expiry while native time and the SQLite clock continue. Both workers acknowledge new targets after resumption. |

The save proof includes the stopped worker's save request, Marshal receipt and committed manifest. Normal cold startup verifies the save pair against the recorded hashes. The stale epoch test presents the real current SQLite target to the old adapter and requires the new epoch's target file to remain unchanged.

In both steady windows the report requires at least 70% of the nominal two-second dispatch count and at least three paired acknowledgements. Drift to the world is target minute minus the worker's acknowledged post-guard minute, wrapped around midnight. Pair drift is Cordon minus Garbage for the same dispatch. The default steady bounds are two game minutes per worker and four between workers. The report also records frame cadence, min/max pre-guard and post-guard drift, actions such as `effect`, `script` and `outside`, weather mismatches and the last 48 accepted frames. It uses bounded counters and pairing state throughout extended runs. A failed evidence gate returns a nonzero exit status and leaves the report and private fixtures for inspection.

The stale interval pauses only target forwarding. A `released` result requires a natural `slowing` receipt with native factor 5.4, the same held target and epoch past six native seconds, and an observed return to factor 6. A worker that stayed at its ordinary factor is `unexercised`. The strict flag requires at least one actual release. An incomplete or observed failed release fails the trial in either mode.

With `--observe-date`, the private Lua observer reads Monolith's `game.get_game_time()` calendar alongside the level's minute and factor. The report counts near-contemporaneous same-day, different-day and unavailable samples and includes the first difference. Separate processes can cross midnight between observations. Date evidence is observational and does not gate minute drift. The SQLite target is a minute of day and weather, so equal target minutes alone cannot prove a shared native date, native save identity or synchronized ALife events.

## Reference paths and decision

- CoP PvP's `xrGame/game_sv_base.cpp::net_Export_GameTime` sends game and environment time and their factors. `xrGame/game_cl_base.cpp::net_import_GameTime` applies both values from the match server. There is one live match clock. This trial copies the one-authority observation model and measures what the production target actually contains.
- xrRazom's `src/xrGame/xrRazom/net/xrr_time_authority.cpp` routes clock changes through the host and applies both ALife and environment deltas in `xrr_apply_clock_delta_ms`. `xrr_apply_time_factor` sets the host-approved factor, and the peer apply path in `xrr_rpc_world.cpp` consumes the host delta. ZoneM's independent workers use their existing restricted align guard in place of co-op's host clock replication.
- Pinned Monolith's `src/xrGame/alife_time_manager.cpp::save/load` stores the native game time and both factors and resets the local timer origin on load. `level_script.cpp::change_game_time` advances ALife and environment by forward whole minutes. `xr_time.cpp` exposes the native calendar, which the observer reads using the stock `utils_data.script` access pattern.

The preceding single-worker and Lua guard result is in [Worker clock](worker-clock.md). The source pins and read-only reference commands are in [Multiplayer references](references.md).

## Verification

`node --test --test-concurrency=1 test/clock-drift-live.test.mjs` covers native frame rejection, the read-only Lua observer, same-dispatch and bounded evidence, stale release classifications, retired adapter rejection, and a real persisted clock advancing through two zero-client zone adapters at production cadence with the listener stubbed.

## January 1 zero-player result

The hidden Windows trial with `--observe-date` passed the ordinary drift checks. The world advanced 63 game minutes across 314 target ticks with zero connected players. Cordon stayed active while Garbage joined late and later stopped, checkpointed and cold-loaded with a different worker epoch. The two steady windows each contained 59 paired readings in 120 seconds. All 118 matched dates and requested weather and stayed within one minute of each other and the target.

The workers continued at the normal factor through the stale interval. Neither entered a natural slowdown, so the trial could not certify the 5.4 to 6 release. A live reading after reload showed about 24 game seconds between the two native clocks. Minute agreement is insufficient to certify the 20-second active hazard guard. Extended drift, hazard onset, sleeping and AI continuity remain separate checks.
