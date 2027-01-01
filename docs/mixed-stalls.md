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

## References and checks

- CoP `xrServer.cpp::Update` processes delayed events, game work and respawns before sending updates. Monolith retains those boundaries and exposes the client-side `CLevel::OnFrame` path. ZoneM's Node tick, native updates and the reporting loop use distinct instrumentation, so the analyzer reports those observations separately. [Pinned references](references.md) · [Tick phase comparison](tick-phases.md)
- xrRazom `xrr_ai_broadcast.cpp::XrrAiBroadcast::on_host_tick` paces host AI broadcasts separately from client frame work. The opt-in spans in `xrr_perf_probe.cpp` supply internal measurements. ZoneM uses recorded phase durations from the actual retained tick and falls back to unattributed counters for older traces. [Pinned references](references.md)

`node --test test/mixed-stalls.test.mjs` covers cumulative maxima, travel and pause context, sampled age episodes, retained phase details across an epoch reset, bounded results and malformed input. Recheck the pinned references before follow-up work under [AGENTS.md](../AGENTS.md). Keep the original trial artifacts outside Git.
