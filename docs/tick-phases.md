# Dedicated tick phase measurements

The January 1 mixed soak recorded nine overruns in its first server lifetime, with a 242.64 ms maximum. The second lifetime recorded zero overruns and a 33.59 ms maximum. The mixed-phase summary covers the later lifetime and shows a 9.29 ms maximum for that interval. The artifact records counts and the longest callback but has no timings for the individual overrun phases or for an already late start. [Mixed endurance result](mixed-soak.md#january-1-mixed-endurance-pass)

## Reference paths

- Vanilla CoP `xrServer::Update` processes game work and respawns, then calls `SendUpdatesToAll()` and conditionally exports game state. Pinned Monolith retains that ordering and additionally flushes client buffers. The dedicated ZoneM tick has a separate SQLite checkpoint and a synchronous worker clock handoff ahead of the replication loop. Timing those boundaries makes them comparable in the callback without adopting the native match scheduler. [CoP server update](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L209-L248) · [Monolith server update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/xrServer.cpp#L241-L285)
- xrRazom uses opt-in QPC spans for native host work and aggregates the results. Its host tick also calls distinct replication stages for AI, physics and corpses. ZoneM uses bounded server-side aggregates and retains a few pressure samples for attribution across a private soak. [xrRazom performance spans](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_perf_probe.cpp#L147-L161) · [Host broadcast stages](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L1236-L1242)

## Capture

The dedicated package includes the core timing hook. Add `tickPhases=true` to a disposable dedicated server's `server.cfg`. The default is `false`. Read the summary from `app.server.stats().tickPhases` in the in-process harness. The mixed soak already captures server stats. For an external harness, set `operatorReports=true` alongside it and read `health.json`. The existing local health cadence becomes the export cadence. Preserve a stat snapshot from each server lifetime across restarts.

The summary includes the tick budget, callback overruns, starts over one tick interval late, maximum start lateness, the lifetime longest tick, and up to eight recent pressure samples. A pressure sample can be a slow callback, a late start, or both. Each phase reports its measured sample count, mean and maximum. The longest callback preserves its phase breakdown even after the recent pressure list wraps. Values are milliseconds, rounded only for display. The data contains time, counts and tick numbers.

| Phase | Included work |
| --- | --- |
| `checkpointMs` | Scheduled in-tick SQLite checkpoint and error handling |
| `worldClockMs` | Reading the world clock in the same scheduled block |
| `workerClockMs` | Synchronous invocation of the worker clock handoff, when available |
| `replicationMs` | Clock encoding and broadcast on scheduled ticks, visibility indexing, pose snapshots, and synchronous `socket.write` calls |
| `otherMs` | Remaining measured time within the callback |

A `null` phase value in a tick means that phase did not run. Socket writes measure synchronous enqueue cost. External network transmission and client presentation are outside the span. Worker AI runs in separate native processes. Worker mailbox polling, scene replies on session messages, worker save timers, and other event-loop callbacks run outside the measured tick. A late start with a short callback can narrow the investigation to work outside that tick, including OS scheduling or runtime pauses, but cannot identify which one occurred.

For a repeat, preserve phase summaries from both sides of the scheduled restart and compare the entries against the mixed trace's cold worker starts, outages and travel. Use the phase of the specific overrun for attribution. Independent phase maxima can come from different ticks.

## Verification

`node --test test/tick-phases.test.mjs` passed four focused tests. The integration test loads the instrumented core from a private source copy and starts a disposable loopback server with an injected 70 ms clock handoff. It checks that the stall reaches the worker-clock phase, preserves the existing overrun count, and appears in both in-process stats and the stopped health report. The coverage also checks the disabled configuration and bounded retention. No native games ran, and the prior soak's overruns cannot be attributed retroactively.
