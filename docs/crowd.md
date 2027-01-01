# Monolith crowd budget check

Use a fresh disposable Windows launcher `Game` directory containing the instrumented `zonem.script` and `zonem_render.script`. Close any game using that copy first. Its `appdata/zonem` mailbox must be absent. The harness starts its own loopback server and starts Monolith in a fresh Cordon session using the launcher configuration. Keep the viewer stationary throughout the run.

```powershell
node harness/crowd.mjs --game "$env:ZONEM_CROWD_GAME" --disposable --output .local/crowd-47.json --peers 47 --seconds 15 --p95-ms 34
```

Choose a new report filename for each run. Defaults are 24 moving peers, a 3-second empty baseline, a 15-second crowd measurement, 120 seconds to settle each transition, and 30 timing samples in the measured crowd. `--baseline-seconds`, `--startup-ms`, and `--min-samples` override those settings. `--p95-ms` enables a frame time budget. `--peers` accepts 1–96 connections. The real server publishes at most 47 remote players to the viewer. Extra peers orbit farther out to keep the visible roster stable, and the harness verifies accepted movement for every connection.

The harness waits for the real client to publish two healthy batches at each transition. During baseline and crowd measurements it checks every batch for sequence continuity, renderer errors, the expected count, and roster identity against recent replication snapshots. Each expected peer must have a visible root and body. Unexpected attached roots fail the check. It disconnects the peers and checks that the game removed their attachments. The JSON report includes both phases, timing distributions, renderer health, successful departure, server counters, and any failure. Failed checks exit with a nonzero status.

Frame times are intervals reported by the game's Lua update callback. The report includes sample count, zero readings, mean, maximum, and percentile upper bounds rounded up to integer milliseconds. Visibility is the engine attachment flag. When Windows process counters are available, the report also includes sampled peak working set and private bytes and average CPU per phase. CPU is relative to one logical core and can exceed 100%. Short phases can have too few process samples to calculate CPU.

The harness requests a clean game quit and removes the appdata mailbox it created after stopping the process. It restores launcher settings it temporarily replaced. Retain the disposable copy's game logs for investigation if a run fails.

Run the focused automation with `node --test test/crowd.test.mjs`. It exercises the production loopback server and bridge with a synthetic game mailbox, including a 48-connection run with 47 visible peers. Use the Windows command above to measure Monolith itself.

## Windows sample with 47 moving peers

One real Monolith client joined 47 simulated network peers. The empty baseline contained 457 game update intervals over 9.84 seconds. The moving phase contained 1,707 intervals over 24.90 seconds. All 114 observed crowd snapshots reported the expected 47 roots, bodies and visible flags. All peers were removed on departure. The crowd phase had no renderer errors.

| Update intervals | Empty | Moving crowd |
| --- | ---: | ---: |
| Median | 14 ms | 14 ms |
| 95th percentile | 17 ms | 17 ms |
| 99th percentile | 205 ms | 24 ms |
| Longest | 950 ms | 817 ms |

The crowd phase reached 2,024,349,696 bytes working set and averaged 100.11% of one logical CPU core. The fixture server processed 10,326 moves, sent 45,422,055 bytes, recorded no overruns and peaked at 5.25 ms per tick. An unrelated native host soak was running on the same PC. The game update intervals include stalls and do not measure display presentation. These figures are one local observation of remote avatars. NPC load, graphics settings, networking and longer runs need separate measurements before recommending a server size.

## Nearest player selection

The server used to send the nearest movement poses but stop at the first 47 scene sessions for weapons, outfits, wounds and firing. In a packed crowd that could leave a nearby wounded arrival without a matching remote state. The scene now shares the movement stream's distance and ID ordering and respects both `maxVisible` and the configured radius. Appearance data keeps its shorter 100 m range and three-second freshness limit. The membership can still differ when a peer sends no native updates or when a pose changes between ticks.

CoP and Monolith process client object updates in `xrServer_process_update.cpp`. Neither picks two independent JSON lists. The xrRazom host uses squared distance to choose interested AI recipients and schedule updates in `xrr_ai_broadcast.cpp`. ZoneM already had a bounded nearest-player selector in `src/world.mjs`. The scene now reuses it for eligible peers. [CoP update](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_update.cpp#L7) · [xrRazom distance policy](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/ai/xrr_ai_broadcast.cpp#L452) · [Pinned Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_update.cpp#L7)

Run `node --test test/scene-crowd.test.mjs test/server.test.mjs test/scene.test.mjs test/crowd.test.mjs`. The 121-peer case originally returned the first distant join and omitted the final wounded arrival. It now returns the nearby arrival first and matches all 47 pose IDs. A three-connection TCP test verifies the configured single-peer cap on both packet types. Separate tests cover level boundaries, stale observations, ties and departures. These checks use simulated sessions.
