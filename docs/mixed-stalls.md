# Analyze mixed soak stalls offline

Run the analyzer against a completed `mixed-soak.ndjson` from the workspace. It reads the original trace without changing it.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/mixed-stalls.mjs artifacts/playtest-1798783064028/mixed-soak.ndjson --gap-ms 2000 --limit 12
```

Use the same command with the completed trial's path for a new run. The JSON output takes `--gap-ms` as the strict lower bound for client and reporting gaps, and `--limit` controls the number of detailed results retained per finding or event type. Lifetime counters remain in the output regardless of that limit. The reader streams the file in bounded chunks, limits individual lines to 512 KiB and retains bounded context and correlation histories. An unfinished final line is flagged and skipped. Malformed complete lines and counter resets without a new server epoch fail the analysis.

## How to read the evidence

| Evidence | What it measures |
| --- | --- |
| `client-frame-peak` | A newly observed cumulative Monolith update-interval maximum over the selected threshold. It gives a lower bound on peak increases. The trace cannot count every long frame, and game updates do not measure display presentation. |
| `client-telemetry-age` | An episode where no new native telemetry batch had been observed for longer than the threshold. |
| `client-snapshot-age` | An episode where the last network state was older than the threshold. |
| `report-gap` | A long gap between harness reports. It measures reporting availability. |
| `server-overruns` | An increase in the cumulative overrun count within one controller epoch. A duration is present only if that sample also records a new lifetime maximum. |
| `server-pressure` | A distinct retained tick that overran its callback budget, started late, or both. Repeated exports of the same tick are deduplicated within each epoch. |
| `server-tick-peak` | A new cumulative maximum for callback duration. Epoch summaries retain the longest measured tick and its phase breakdown when present. |

An observation window brackets reports. For a cumulative client frame peak, the possible window extends backward by the reported interval so it can include the start of the update gap. Age episodes record the first threshold crossing and track later sampled peaks separately. Associations are overlaps between possible windows within a matching server epoch. Planned zone travel, outages, churn, restarts and explicit pauses appear as context when their recorded windows overlap. An early tick visible at the first sample is marked without a lower time bound and receives no overlap attribution. This avoids placing pre-trace pressure at the first report timestamp.

For a measured overrun, the largest phase is selected from that tick's own measurements. The phase-specific lifetime maxima may come from different ticks. A late start with a short callback indicates delay outside the measured callback and leaves the source unresolved. A callback dominated by `otherMs` leaves its internal source unresolved. Counter-only overruns remain explicitly unattributed. The analyzer records temporal overlap without assigning a cause to a client pause, a late start, a native worker, the network or the operating system.

## Completed trace evidence

- The 125-minute trace in `playtest-1798783064028` contained 8,328 records. Alpha's 2,487 ms and Bravo's 2,593 ms maxima first appeared at 2,809.572 s in steady Cordon during epoch 0. Both possible windows overlap the 2,975.58 ms harness reporting gap and the same individual churn window. Neither window overlaps a recorded overrun increase, a map trip or a controller restart.
- The 242.64 ms tick maximum was first reported at 2,819.075 s, with an observation window from 2,817.714 s to 2,819.075 s. The original lifetime logged nine overruns and the replacement logged zero. The old trace has no tick phases, so all nine remain unattributed.
- The older completed instrumented trace in `playtest-1798805241765` had no callback overruns and no client update maxima above 2 seconds. Epoch 0 recorded 11 late starts, with nine distinct pressure ticks available in the trace. The 553.811 ms maximum lateness is visible before the first report's lower time bound, so it cannot be placed on a particular travel or pause. The retained late-start samples point to time outside the measured callbacks. [Tick phase definitions](tick-phases.md) · [Mixed endurance result](mixed-soak.md#january-1-mixed-endurance-pass)
- The completed abrupt-controller trial in `playtest-1798805522028` contained 8,344 records, no 2-second report gap and no callback overruns. Alpha's largest update interval was 902 ms and Bravo's was 874 ms. The longest retained steady late start was 173.315 ms at epoch 0, tick 14364. Its callback ran for 0.992 ms. The sample brackets it between 689,070.78 and 690,082.60 ms. The early 242.922 ms late start was visible in the first sample without a lower bound. The NDJSON mixed window recorded 15 late starts, while the stopped trial report includes startup and teardown and recorded 19. Neither report locates the outside-callback work. [Abrupt controller trial](mixed-hard-stop.md#125-minute-windows-run)

## Capture the next private run

The optional Node preload records synchronous filesystem and SQLite call spans of at least 8 ms, GC spans of at least 8 ms and a 25 ms timer probe that records delays of at least 20 ms. It records main-thread CPU over each delayed timer interval. The reporter marks the elapsed time of the mixed NDJSON writes. During a controller hard-stop trial, the child inherits the preload and records separate spans under its own PID. In the in-process trial the reporter also hosts the controller. Production client and server entry points need no changes.

Populate `$playtestArgs` with the arguments of the existing disposable mixed playtest command. Run from `E:\ZoneM` using the Node version with `process.threadCpuUsage`.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
$probeDir = Join-Path $env:TEMP ('stall-probe-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $probeDir | Out-Null
$previousOptions = $env:NODE_OPTIONS
$previousProbe = $env:ZONEM_MIXED_STALL_PROBE
try {
    $env:ZONEM_MIXED_STALL_PROBE = $probeDir
    $env:NODE_OPTIONS = "$previousOptions --import=file:///E:/ZoneM/harness/mixed-stall-probe.mjs".Trim()
    node harness/playtest.mjs @playtestArgs
} finally {
    $env:NODE_OPTIONS = $previousOptions
    $env:ZONEM_MIXED_STALL_PROBE = $previousProbe
}
```

Pass the completed report directory printed by the run. Keep the probe directory with that run.

```powershell
$trace = 'artifacts/playtest-<run>/mixed-soak.ndjson'
node harness/mixed-stall-attribution.mjs $trace $probeDir --gap-ms 2000 --limit 12
```

The companion analyzer aligns timed spans with the existing observation windows using the reporter's two lowest write-offset measurements. The output retains the full offset spread, records a timing margin, excludes incompatible clocks, and restricts controller results to the PID reported for the relevant epoch. The result also identifies probes with an incomplete tail, missing stop marker, or recorded drops. A lower threshold such as `--gap-ms 500` includes smaller client update peaks. Standalone `mixed-stalls.mjs` still reads older traces without probe files.

Synchronous filesystem spans distinguish recognized native mailboxes, native save files, soak-report writes and other files. SQLite spans cover synchronous connections and common statement operations, including `exec` for transaction boundaries. They measure API wall time, which can include CPU, I/O or waiting. The sidecars contain operation labels, timings and process IDs. They omit paths, SQL text and contents. They use asynchronous writes, drop samples under output backpressure and cannot recover buffered tail entries when the controller is killed.

A matched span places observed work in the same possible time window. A delayed timer with little main-thread CPU can reflect scheduling delay, an uninstrumented wait or off-thread work. Short calls can accumulate below the span threshold. Native workers, client engine callbacks, GPU/presentation, OS readiness and async filesystem completions are outside this probe. The existing `mixed-native.ndjson` sampler supplies process-level CPU and memory at three-second intervals. Its intervals are too broad to attribute a 173 ms event to a particular native thread. Direct native scheduling attribution still needs synchronized native callback timings or an OS scheduling trace. The original 242.64 ms overrun predates these measurements.

## References and checks

- CoP `xrServer.cpp::Update` processes delayed events, game work and respawns before sending updates. Monolith retains those boundaries and exposes the client-side `CLevel::OnFrame` path. ZoneM's Node tick, native updates and the reporting loop use distinct instrumentation, so the analyzer reports those observations separately. [Pinned references](references.md) · [Tick phase comparison](tick-phases.md)
- xrRazom `xrr_ai_broadcast.cpp::XrrAiBroadcast::on_host_tick` paces host AI broadcasts separately from client frame work. The opt-in spans in `xrr_perf_probe.cpp` supply internal measurements. ZoneM uses recorded phase durations from the actual retained tick and falls back to unattributed counters for older traces. [Pinned references](references.md)

The new probe follows the separation in CoP `xrServer::Update` and pinned Monolith `CLevel::OnFrame` and `ClientReceive`. The latter has native wallmark, event and network work that takes place outside the Node controller. xrRazom `XrrNetManager::tick_host` and `tick_peer` use separate native frame dispatch spans. ZoneM captures Node operations around the existing tick and correlates them without changing the native simulation. [Pinned references](references.md)

`node --test test/mixed-stalls.test.mjs test/mixed-stall-probe.test.mjs` covers cumulative maxima, travel and pause context, retained phase details across epoch resets, bounded outputs and malformed input. The new fixture executes real SQLite with an injected wait and exercises a delayed synchronous mailbox read. It checks process attribution, clock drift and trace identity. The Windows paired run below exercised the preload in both controller generations and the reporter. Recheck the pinned references before follow-up work under [AGENTS.md](../AGENTS.md). Keep original trial artifacts outside Git.

## Instrumented 32-session recovery

Two DX11 observers and 30 synthetic players ran for seven minutes with five scheduled trips, a 60 ms one-way relay, a shared interruption and abrupt controller termination. The shared interruption took 5.08 seconds to recover. Rejoining after the crash took 30.59 seconds. After the timed phase both observers travelled to Garbage and returned on their original connections. The server recorded 46,536 and 18,904 moves over its two lifetimes with zero rejections, skipped snapshots and tick overruns. Maximum tick work was 31.51 and 23.66 ms. The p95 client update interval was at most 15 ms for both, with maxima of 444 and 484 ms. The two missed telemetry batches were split evenly. These are update intervals and do not measure display presentation.

The analyzer correlated three process logs with 453 reporting anchors. Two measurable delayed starts during map work were 91.701 and 101.105 ms late. The first window included a 65.24 ms controller file flush, the second a 50.543 ms synchronous native mailbox read. Both had controller timer gaps over 96 ms. The windows cover multiple operations and cannot assign a single cause. The [travel analysis and revised file labels](mixed-stall-travel.md) distinguish a status flush from a native mailbox read on the next run. The larger 216.678 ms startup maximum predates the first timing anchor. The four stale snapshot findings over two seconds fell within the forced restart. The live probe did not reproduce the older 242.64 ms overrun.

All 27 paired checks ran through shutdown. The optional [walk trace](npc-walk-trace.md) closed with zero eligible tracks near the Cordon exit, leaving the combined command unsuccessful. Both observers reported zero NPC rows in the final mixed sample. Use a populated Cordon location to test visible NPC motion separately.
