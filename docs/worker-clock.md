# Clock alignment across active workers

Set `workerClock=observe` in a disposable server's `server.cfg` to measure each worker against the persisted ZoneM world clock, even at zero players. The default is `off`. A supervisor restart is required. `align` additionally permits small corrections. Leave this experimental mode out of live worlds until native checkpoint, scripted weather and ALife behavior have been compared.

On the server's two-second world update, each active worker receives the same minute of day and sky in its private mailbox. A per-boot worker epoch and increasing sequence protect against retired targets. `clock-sample.txt` records the epoch, sequence, target minute, minute before and after, signed difference before, action, time factor and actual sky, followed by an END line. Read complete samples only. Compare samples with the matching target. Workers may start at different times, so sequence numbers are local to a worker.

The signed difference follows the short way around midnight. Within a minute the clock runs freely. Lag beyond that can advance at most two game minutes per update. A leading worker runs at 5.4 instead of the stock 6 until it catches up. A stale feed, snapshot or pause releases that adjustment. Active effects, script overrides and gaps over 30 minutes defer alignment. This does not repair divergent dates or replay missed events. A fresh worker from a different save can remain outside that window indefinitely.

## Implementation check

CoP PvP exports game and environment clocks and rates in `xrGame/game_sv_base.cpp` for the client import in `game_cl_base.cpp`. xrRazom applies a host correction through `xrr_rpc_world.cpp` and its time guard, and `xrr_patch_weather.script` manages the time factor during sleep. Both have a single simulation authority. ZoneM uses its stored world epoch across separate single-player ALife processes. Pinned Monolith's `level_script.cpp` exposes unsigned whole-minute advances, so there is no backward jump. See [pinned sources](references.md).

`node --test test/worker-clock.test.mjs` passed on Windows. Two simulated worker directories received one real server clock with zero connected players. The real worker Lua ran against an emulated level for three game days, including pause, staleness, midnight, a five-minute setback, an external rate change and storm deferral. Observation left time and weather unchanged. Native worker evidence is pending.
