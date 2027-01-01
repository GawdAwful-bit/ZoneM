# Private WARP worker footprint comparison

Run from the ZoneM workspace with Windows Node 24+, PowerShell 7 and the existing `dedicated/WorkerWindow.exe`. Use the stopped disposable Game and verified executable supplied for build 53139429043. The output directory must be new and on the same volume as the source so the normal provisioner can link the packed archives.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/worker-footprint.mjs --live --source .local/dx113-source --build .local/work301 --out .local/worker-footprint-53139429043
```

The driver verifies executable SHA-256 `2FA2B347E2F55B1B5D6B8F3219B357400C3D41B29F51181497B0EEF1BEA915C9`. It stages the executable and supplied license into a fresh private source, then uses the unchanged `native-save.mjs --combat` scenario for each profile. Each run gets its own disposable worker directory and must finish the same stock corpse save and cold restore before the next run starts. The existing path-and-parent-checked window helper hides the worker.

| Profile | Configuration |
| --- | --- |
| `warp` | WARP DX11 offscreen, reduced precache, ordinary alternate mesh buffers, ordinary offscreen target |
| `warp-mesh` | Same settings with the alternate shadow mesh omitted |
| `warp-mesh-640` | Same mesh omission with the 640 × 360 private target |

All three profiles preserve the stock fog volume option and record its effective configured value. Add `--fog-bypass` to run a separate baseline-sized fog comparison after the three profiles. It runs only if both baseline logs show stock fog configured on. The optional profile restores the baseline mesh and target flags, so its memory comparison isolates the fog flag.

## Evidence and stop conditions

The driver uses one PowerShell sampler and two instrumented native boot handles per profile. At approximately 500 ms intervals it measures private bytes and working set for the exact owned executable and process creation time. It does not enumerate other games. Sampling records startup, the first observed native population, combat and shutdown when a sample is available during that phase. A short phase can finish between samples. Peaks are sampled bounds, and process memory includes ordinary allocations beyond the DX11 resources. The report compares mesh omission with `warp`, the smaller target with `warp-mesh`, and optional fog bypass with `warp`.

Each profile directory retains `memory.ndjson`, the isolated game and its closed `fresh.log` and `restore.log`. The driver archives each engine log after the owning worker stops, before the next boot can overwrite it. It streams the closed log for the existing comparison markers. `worker-footprint.json` records phase totals, target sizes, precache evidence, fog configuration, geometry buffer deltas, worker boot epochs and the restored corpse ID. A missing ready or teardown marker fails the profile even if the native-save assertions passed. The geometry comparator verifies that ordinary buffers match and checks the removed alternate buffers for both boots.

The storage guard checks free space before staging and at short intervals during the run. At or below 8 GiB free on the system volume it requests graceful cancellation. It also checks the temp and output volumes. The driver keeps its scratch files on the configured workspace volume. A six-minute per-profile limit stops a stalled run through the same owned worker shutdown path. The driver waits for its native-save child to close before considering another profile. No PID is accepted as an input. A failed or canceled run retains its sampled evidence in the output root.

## Reference comparison and verification

- CoP `xrEngine/device.cpp::CRenderDevice::End` reduces precache and releases its resources on the final tick. The native dedicated match build has a separate render path. Neither those match paths nor the observed memory here certify a renderer-free stock ALife worker. [Pinned references](references.md) · [Renderer skip](renderer-skip.md)
- xrRazom's `xrEngine/device.cpp` still pairs `Begin` and `End` with the render callbacks. `xrr_mirror_spawn.cpp` delays renderer registration during precache, and `xrr_perf_probe.cpp` records optional in-engine work spans. A closed-log readiness check and an external process measurement cover different work. [Pinned references](references.md)
- Pinned Monolith `CRenderDevice::End` preserves the last texture cleanup, light teardown and sound restoration. The existing offscreen and reduced-precache comparators check those lifecycle boundaries while the geometry comparator measures alternate buffer descriptors. The native-save harness still verifies actual combat and stock save recovery. [Offscreen experiment](worker-offscreen.md) · [Precache experiment](worker-precache.md) · [Fog experiment](worker-renderer-fog.md)

`node --test test/worker-footprint.test.mjs test/worker-offscreen.test.mjs test/worker-precache.test.mjs test/worker-renderer-fog.test.mjs test/worker-fast-geometry.test.mjs` passed 13 tests. The private sampler was also exercised against an owned PowerShell process. No game was launched while adding the driver. Native memory and both boot results remain to be measured with the command above.

Before follow-ups, recheck both multiplayer references and pinned Monolith under [AGENTS.md](../AGENTS.md). Keep the worker assets, executable, license and native evidence in the disposable private roots.
