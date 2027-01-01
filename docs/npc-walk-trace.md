# Native NPC walking trace

## Mixed playtest capture

The paired runner can stage and remove the probe on Alpha and capture the opening 30 game-clock seconds of steady mixed load. Supply two disposable launcher folders, the current Windows server package, and separate disposable Cordon and Garbage workers for the hard-stop trial.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/playtest.mjs --alpha E:\private\alpha --bravo E:\private\bravo --server E:\private\server --worker E:\private\cordon-worker --garbage E:\private\garbage-worker --mixed 32 --mixed-seconds 420 --mixed-trips 5 --mixed-crash --mixed-protect --native --compact --lag --background --walk-trace
```

The capture arms after the existing `steady-start` marker, when the full cohort is visible to both observers. It runs concurrently with the server and scheduled mixed load. With the probe staged, individual connection churn uses a 46-second interval so the first churn leaves time for the capture and its completion grace. Relay outage, travel and restart times still come from the mixed trial schedule. Schedules with an interruption before 46 seconds of steady load are rejected.

`report.json` records the independent `walkTrace` result. A completed, empty or scoped trace is archived as `alpha-npc-walk-trace.txt` for offline analysis. An empty or failed capture makes the requested optional acceptance fail while the mixed results and normal shutdown still run. Probe cleanup runs after the original clients exit.

The launcher checks its packaged script list before play. Anomaly's `axr_main.on_game_start` independently discovers both staged `*.script` modules under `$game_scripts$`. The offline fixture runs the launcher's actual script verification and evaluates both Lua boot orders. Both probes can be staged together. When measuring unforced carrier-to-body lag, run the walk probe without `--pacing`, since frame pacing forces an attachment transform update for its own measurement.

## Standalone capture

Stage the probe on a stopped, disposable Windows observer game. Start the normal private mixed-load trial with that observer and let it join the Cordon or another supported map. Use an observer that can see stock NPCs walking. Run the capture while the trial is in progress. The probe never spawns an NPC, moves a player, changes an attachment, forces a transform update or controls the server.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/npc-walk-trace.mjs stage --game E:\private\observer\Game --disposable
# Start the private trial normally and wait for the observer to join.
node harness/npc-walk-trace.mjs capture --game E:\private\observer\Game --disposable --seconds 30 --tracks 4 --trace E:\private\walk.txt --output E:\private\walk.json
# After the observer exits.
node harness/npc-walk-trace.mjs clean --game E:\private\observer\Game --disposable
node harness/npc-walk-trace.mjs analyze --trace E:\private\walk.txt
```

Use new output paths. Omit `--trace` to keep just the summary, or omit `--output` to print the summary. The game must have the regular ZoneM scripts and stock filesystem aliases. Staging adds one separate Anomaly `on_game_start` module in the disposable game. The existing renderer and launcher scripts remain as installed. Each capture arms one current replica connection for 5–60 game-clock seconds and up to six anonymous tracks. The standalone command waits up to 15 extra wall-clock seconds for completion. For additional observers, stage and capture each game independently.

The module wraps the renderer's normal population intake and frame callbacks. It calls stock rendering first, then reads visible native carrier and child-body transforms at intervals of at least 33 ms. It enrolls the first eligible NPCs seen moving at walking speed and keeps their slots until they disappear or change model. New lifetimes get new slots while capacity remains. Values are NPC-relative XZ displacements and relative game-clock times. Neither output includes connection keys, game or account IDs, NPC names, model paths, absolute positions or machine paths. Traces use batched writes and stop at 18,000 records. A session or clock change ends the capture. The command returns a failure exit code if coverage is empty or capture ends early, while preserving a complete report with that status.

## Reading the report

- `walkingInputGapMs` measures the spacing of distinct targets inside qualifying windows. The analyzer groups positions within 2 cm, requires sustained arrival-derived speeds from 0.35 to 2.6 m/s, and excludes sharp turns, gaps over one second, and intervals marked as engaged or reacting. Those gates identify walking-speed motion. They do not identify the exact native gait animation.
- `heldAtTargetMs` counts body movement below 1 mm between frames within 2.5 cm of the last distinct target. `heldBehindTargetMs` counts the same lack of visible motion while the body is still short of that target. `lateAtTargetMs` is the at-target portion after 240 ms without a distinct target. `heldWithRepeatMs` is the at-target portion after a repeated receipt within the same window. Repeats and late time can overlap.
- `catchUpMs` measures target arrival to the first observed body sample within 2.5 cm of it. A superseding target or a frame gap over 120 ms can censor a window. Gaps and unobserved edges are counted under `unobservedMs`, with no motion inferred across them. Carrier and body speeds and their separation help identify whether the visible child is trailing its carrier.

Use `measuredTracks`, `qualified`, and `measuredMs` to check coverage before comparing runs. Walking-speed segments between receipts cannot establish that the worker was moving continuously throughout a gap. There is no worker clock on these rows, so a late distinct input cannot be assigned to the AI, worker sampling, network, bridge, or client mailbox. Sampling can miss short pauses. A body transform read measures translation, including any deferred native attachment update, rather than skeletal articulation or what the GPU presented.

## Reference and test evidence

- The original CoP `M_UPDATE_OBJECTS` path imports remote objects, and `CCustomMonster::net_Import` only queues newer server timestamps. Pinned Monolith retains interpolation between queued states. Its `script_attachment::GetTransform` returns the current render transform. The probe uses that read without forcing the engine to recalculate it. [CoP and Monolith movement](npc-cadence.md#reference-decisions) · [Pinned attachment getter](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.h#L375)
- xrRazom sends NPC snapshots with worker ticks and a source clock. `xrr_apply_npc_state_bulk` drops duplicates and small reorders, then maps the worker clock into its mirror timeline. ZoneM's Lua population renderer receives targets with a local application time. The report measures this application boundary and samples the resulting attachments on the same game clock. [xrRazom sender and receiver](npc-cadence.md#reference-decisions)
- The [earlier replay](npc-cadence.md#observed-comparison) used authored walking paths. The [earlier native fixture](npc-cadence.md#live-monolith-walk) used a synthetic bandit feed and saw two paused frames in the adaptive 165 ms trial. Its scripted motion was useful as a cadence baseline. This probe leaves every stock AI decision in place and measures each eligible segment independently.

Run `node --test --test-concurrency=1 test/npc-walk-trace.test.mjs test/npc-walk-trace-mixed.test.mjs test/npc-cadence.test.mjs test/npc-reaction-live.test.mjs` for the offline analyzer, stager, Lua hooks, steady marker and optional failure tests. The capture fixture waits for the actual arm callback and cancels and joins the asynchronous capture before deleting its temporary game. All 22 tests passed.

## Cordon village under load

The first capture at the northern exit had no walking tracks. A second run kept two real Monolith clients and 30 simulated connections in Cordon with the lag relay enabled. In 30 seconds the observer collected 710 visible samples per stalker for three stock stalkers.

| Stalker | Qualifying intervals | Distinct input gap p95 | Measured walking | Unobserved |
| --- | ---: | ---: | ---: | ---: |
| 1 | 100 | 341 ms | 21.239 s | 4.380 s |
| 2 | 115 | 345 ms | 24.456 s | 5.015 s |
| 3 | 115 | 345 ms | 24.456 s | 5.015 s |

All three tracks had zero measured time held at or behind the target and zero measured separation between body and carrier. The largest gap between samples was 177 ms. The 14.410 seconds of unobserved movement summed across the actors remain unknown. This sample cannot exclude shorter pauses, animation problems, other maps or stalls over a real internet connection.

The trace sealed before the planned restart. Later the paired check timed out waiting for the downed player's zero health to reach the teammate. The overall trial failed.

The [repeat with corrected protection cleanup](mixed-protection-release.md) passed all 79 checks. Three stalkers had 247 qualifying walking intervals in 715 samples each. Two tracks each recorded a 35 ms hold at the target. None held behind the target. Distinct input gap p95 was 349 ms and the largest sampling gap was 201 ms. The short holds and unobserved time still warrant testing outside the local relay.
