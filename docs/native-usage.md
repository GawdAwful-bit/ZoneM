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

## References and limits

CoP draws frame and renderer statistics in `xrEngine/Stats.cpp`. Its level loop advances Lua collection. xrRazom's `net/xrr_perf_probe.cpp` reports windowed frame time and stutters. Both xrRazom and pinned Monolith run the collector in `src/xrGame/Level.cpp`. These paths do not supply a continuous comparison across independent game processes that exit and restart. ZoneM retains the in-game frame samples, reads the Lua counter without advancing the collector, and uses Windows process counters for native private memory. See [source revisions](references.md) and [mixed run](mixed-soak.md).

Windows checks exercised the PowerShell sampler against a disposable directory, preservation of an existing trace, CPU calculations with PID reuse, partial samples, and malformed records. The Lua observer test runs the actual callback with stubbed heap and attachment values. Native heap telemetry requires the updated test build.
