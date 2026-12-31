# Process memory and CPU during native sessions

Start the disposable games and workers, then run the following in PowerShell 7 from the checkout. Supply actual test directories containing `bin\AnomalyDX11.exe` and a new output filename. The output directory must exist. The optional final report path stops sampling once the run ends.

```powershell
$games = '.local/alpha/Game','.local/bravo/Game','.local/worker-cordon','.local/worker-garbage'
./harness/native-usage.ps1 -Roots $games -Report artifacts/native.ndjson -Seconds 8100 -Interval 5 -StopOnReport artifacts/run/report.json
node harness/native-usage.mjs artifacts/native.ndjson
node --test test/native-usage.test.mjs test/crowd.test.mjs test/mixed-soak.test.mjs
```

The sampler looks up processes by the exact executable paths, without attaching to them. Slots follow argument order from zero. The raw file stays local. It contains timestamps and PIDs but no executable paths or launch arguments. Reopening an existing output fails. An absent slot is a missing observation, not a zero measurement. The reader rejects overlapping instances in the same slot. Process identity combines slot, PID and startup time so a restart cannot create a negative CPU delta.

Each output row covers one observed process lifetime. CPU is the change in all-thread processor time divided by elapsed monotonic time. A value of 1 corresponds to one logical core. Memory uses private committed bytes. Resident peak is the maximum sampled working set and includes shared pages. The combined peak counts only frames where every slot was present. Initial and final values exclude time outside the capture. A rising private count by itself does not locate a leak.

The paired crowd harness now also samples Lua's reported heap in KiB on test clients. It calls `collectgarbage('count')` only when a valid crowd test is active. Older launchers omit this field. Use it with the process time series and repeat on the same map with and without moving peers to separate Lua growth from native allocations. Do not infer GPU use or total free memory from those counters.

## Comparing occupied and empty phases

Run a short controlled comparison with a single disposable launcher and its matching packaged server helper. The script requires a fresh mailbox. The optional after phase begins only once the departing attachments have disappeared.

```powershell
node harness/crowd.mjs --disposable --game .local/alpha/Game --background-server .local/test-server --output .local/usage-check.json --peers 30 --baseline-seconds 45 --seconds 90 --after-seconds 45
```

Compare the change in private bytes over the sampled duration of each phase with the first, peak and last Lua readings. Account for loading and caching. The seven crowd tests passed on Windows, including a synthetic rise in Lua allocation during occupancy followed by a return to baseline.

CoP's `Actor_Network.cpp` and xrRazom's `xrr_peer_avatar.cpp` implement `net_Destroy` for actors. ZoneM uses script attachments, so the relevant pinned engine cleanup is `CLevel::remove_child` and `script_attachment` destruction. The harness checks the actual attachment hierarchy during departure. That check cannot prove that native allocation was reclaimed.

## Isolating growth on December 31

On the same disposable DX11 client, 30 moving peers added 126.91 MiB of private committed memory over 90 seconds. A subsequent 45 seconds with no peers added 0.43 MiB. The Lua heap remained around 29 MiB. Repeating with stationary peers reproduced the growth. Removing the individual equipment, animation and bone probes through `--hierarchy-only` still added 44.45 MiB in a 30-second stationary phase and 36.59 MiB in a 30-second moving phase.

To separate rendering from networking use `--attachment-seconds 20 --stationary-seconds 30 --seconds 30 --baseline-seconds 15 --after-seconds 15 --peers 30` on the standalone crowd command. The harness temporarily appends a script to a private, unshared copy of the renderer, then restores the original. The control uses visual-only roots without ALife objects. It calls the production carrier and body creation functions once. No synthetic peers join until after the control objects have been removed. Every transition requires a receipt and the normal crowd hierarchy check stays active.

| Phase | Seconds | Original private MiB change | Packet ownership private MiB change |
| --- | ---: | ---: | ---: |
| Empty baseline | 15 | +3.26 | +5.20 |
| 30 visible carriers | 20 | +6.32 | +1.49 |
| Add animated bodies | 20 | +23.93 | +0.62 |
| Same roots hidden | 20 | 0.00 | 0.00 |
| Control objects removed | 20 | 0.00 | 0.00 |
| 30 stationary peers | 30 | +37.39 | −0.08 |
| 30 walking peers | 30 | +45.97 | +2.03 |
| All peers gone | 15 | +0.14 | 0.00 |

The pinned `Level.cpp` updates attachments every frame. `script_attachment::RenderAt` checks visibility before submitting a dynamic visual. The comparison narrows the growth to an active drawing path. It does not identify an allocator or prove which engine subsystem retained memory. The harness uses ZoneM pings while peers stand still to meet the existing 15-second input deadline. Rechecked CoP and Monolith ping handling in `Level_network_compressed_updates.cpp` and xrRazom's keepalive messages. All 20 targeted crowd, mixed session and sampler checks passed.

Paired test traces also collect Anomaly's raw satiety and water-deprivation values, radiation, bleeding, stamina and time when available. The test observer reads the same `actor_status.get_satienty(false)` and `actor_status_thirst.get_water_deprivation(false)` values as the stock scripts. It does not modify survival conditions. CoP and Monolith update satiety through ActorCondition and xrRazom's player bridge accounts for early-outs in UpdateCondition. No cause can be assigned to the previous downing from a later run.

## Experimental packet ownership

In original CoP, `Layers/xrRender/r__dsgraph_build.cpp` stores the submitted matrix by value. Pinned xrRazom and Monolith both copy each non-game-object transform into `CDSGraphManager::owned_transforms` before multiple culling checks. The graph retains that list separately from the drawing queues. The visible attachment controls above fit this allocation pattern.

The experimental visual build applies `native/attachment-transforms.mjs` after the visual-only patch. A submitted non-object transform is copied once and shared only by packets from that submission. Dropping a culled submission or the final packet releases the copy. Normal game objects keep their borrowed matrices. The separate 3D icon list and its cleanup stay in place. This avoids clearing a shared list while shadow, custom FOV or secondary queues still reference it. Rechecked the pinned packet constructor, sort paths, shader bus copies, `xr_vector::clear_not_free` and `RenderAt` before patching. The focused source test covers 28 insertion paths and refuses source drift. All four [pinned builds](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52960308408) passed. The visual artifact from `e239271` was verified against its archive digest, probed and staged only in disposable clients. The December 31 repeat of the same control phases above passed at a 95th-percentile game callback interval of at most 17 ms. Private bytes include allocator reuse and can decrease. This trial isolates the draw workload from ALife.

## Extended moving crowd

A second run used 45 seconds with no peers, 300 seconds with 30 moving peers, then 45 seconds after departure. The active phase produced 298 process samples over 299.39 s. Private bytes started at 5,088,817,152, peaked at 5,090,979,840 (+2.06 MiB) and finished at 5,075,423,232 (−12.77 MiB). The client averaged 0.74 CPU cores during that phase. The initial empty phase grew by 23.80 MiB and the final empty phase changed by −0.02 MiB. All 30 movers and their departure were verified. The 95th-percentile callback interval stayed at or below 17 ms. This is a single native game without a full ALife population. A mixed two-game endurance run is still required.

## References and limits

CoP draws frame and renderer statistics in `xrEngine/Stats.cpp`. Its level loop advances Lua collection. xrRazom's `net/xrr_perf_probe.cpp` reports windowed frame time and stutters. Both xrRazom and pinned Monolith run the collector in `src/xrGame/Level.cpp`. These paths do not supply a continuous comparison across independent game processes that exit and restart. ZoneM retains the in-game frame samples, reads the Lua counter without advancing the collector, and uses Windows process counters for native private memory. See [source revisions](references.md) and [mixed run](mixed-soak.md).

Windows checks exercised the PowerShell sampler against a disposable directory, preservation of an existing trace, CPU calculations with PID reuse, partial samples, and malformed records. The Lua observer test runs the actual callback with stubbed heap and attachment values. Native heap telemetry requires the updated test build.
