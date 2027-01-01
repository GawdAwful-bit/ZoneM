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

## Focused loading-draw comparison

`--loading-draw` selects only two profiles on build `53154018543` from commit `4915ec6`. It expects binary SHA-256 `1ED0F03403BB745FDAE57081C6392935A4DEAA967516A70BB2410527344A4E4C`. The standard profiles and `--fog-bypass` use build `53139429043`. Choose the flag for the supplied binary. [Native loading-draw experiment](worker-load-draw.md)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/worker-footprint.mjs --live --loading-draw --source .local/dx113-source --build .local/work358 --out .local/worker-footprint-53154018543
```

`warp-load-control` sets `ZONEM_WORKER_LOAD_DRAW=0`, and `warp-load-skip` sets it to `1`. Both use the baseline WARP offscreen surface, reduced precache, ordinary shadow meshes and stock configured fog. Each runs the same native-save combat, save and cold restore scenario. The mode runs no geometry, surface-size or fog comparisons.

The report's `comparison.warp-load-skip.loadingDraw` contains `fresh` and `restore` comparisons from the respective closed logs. Each must have an eligible control draw repeated in a matching load and omitted device attempts in the candidate while retaining its initial eligible draw. The checker requires both offscreen workers to reach steady simulation and close normally, and it verifies that each load-draw log belongs to the owned native PID. The report also retains per-boot counts and memory deltas against `warp-load-control`. A valid draw count measures skipped frame attempts. Sampled process memory and the gameplay assertions provide separate evidence.

## Focused detail-graphics comparison

`--detail-graphics` is reserved for CI run `53158535610` at commit `dd5935b`. The worker archive matched the GitHub artifact SHA-256. The driver requires executable SHA-256 `0E5B08532104F1DCF0C8B866B8117C1486A4A2FC0C02DBC627C02ADAA43D4AEE` for both the input and staged copy. The loading-draw and fog comparisons keep their existing build pins.

Use the directory containing the verified `AnomalyDX11.exe` and `License.txt` for `--build` once the pin is filled.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/worker-footprint.mjs --live --detail-graphics --source .local/dx113-source --build .local/worker-detail-53158535610 --out .local/worker-footprint-53158535610
```

`warp-detail-control` and `warp-detail-skip` run only that pair, with `ZONEM_WORKER_NO_DETAILS` set to `0` and `1` respectively. Both keep the baseline target size, shadow meshes, reduced precache and stock fog. `comparison.warp-detail-skip.detailGraphics` contains separate `fresh` and `restore` comparisons. For each boot, the checker verifies the log's native PID, matching detail loads, measured allocation in the control, and the recorded bypass in the candidate. The native save and cold restore assertions and the existing offscreen readiness checks also apply to each profile. The report preserves per-boot memory sampling and uses the detail control as the memory reference.

CoP's dedicated device loop separates frame updates from renderer dispatch. xrRazom loads detail assets through R4, separately from CPU collision and game objects. Pinned Monolith's empty detail manager skips decorative render work and leaves the other world resources available. These differences are why the footprint comparison checks both the renderer allocation records and the native gameplay scenario. [Detail graphics reference audit](worker-detail-graphics.md#reference-path-and-safety-boundary)

## Focused direct-WARP comparison

`--direct-warp` selects the experimental worker built from commit `444484e`. The driver checks both the supplied executable and the staged copy against SHA-256 `8838572A4BEA2877A014EE3F8BC4EEA73BDED6E9C8E7267EEF8A794513F19632` from [run 53163446823](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53163446823).

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/worker-footprint.mjs --live --direct-warp --source .local/dx113-source --build .local/worker-direct-warp-444484e --out .local/worker-footprint-direct-warp
```

Use the verified build directory containing `AnomalyDX11.exe` and `License.txt`. The pair runs only `warp-driver-control` and `warp-driver-direct`, using `ZONEM_WORKER_DIRECT_WARP=0` and `1`. Both use the baseline offscreen surface, reduced precache, normal shadow meshes and stock fog. The older modes keep their existing build pins and profiles.

`comparison.warp-driver-direct.directWarp` contains separate `fresh` and `restore` results. Each closed log must carry evidence from the owned native PID. Each pair must show matching software feature level and private targets, one explicit adapter selection and an engine-owned factory in the control, and driver-selected WARP with no engine-owned factory in the candidate. Both processes must reach steady simulation and close normally. The native-save scenario checks combat and cold restore, and the report compares each boot's sampled memory with the corresponding control boot.

CoP creates a DXGI factory to enumerate adapters. xrRazom retains that factory for its DX11 HWND swap chain. Pinned Monolith reads the adapter description before selecting formats and dimensions, so the direct route retains the software adapter obtained from the device itself. The pair checks that this change removes the engine-owned factory and explicit selection step. D3D11 and DXGI still participate in the boot. [Direct WARP source audit](worker-direct-warp.md#source-comparison)

Ten focused offline tests passed, including the verified executable pin, exact mode and PID checks, and separate fresh and restore comparisons. Native results for this pair remain pending.

## Evidence and stop conditions

The driver uses one PowerShell sampler and two instrumented native boot handles per profile. At approximately 500 ms intervals it measures private bytes and working set for the exact owned executable and process creation time. It does not enumerate other games. Sampling records startup, the first observed native population, combat and shutdown when a sample is available during that phase. A short phase can finish between samples. Peaks are sampled bounds, and process memory includes ordinary allocations beyond the DX11 resources. The report compares mesh omission with `warp`, the smaller target with `warp-mesh`, and optional fog bypass with `warp`.

Each profile directory retains `memory.ndjson`, the isolated game and its closed `fresh.log` and `restore.log`. The driver archives each engine log after the owning worker stops, before the next boot can overwrite it. It streams the closed log for the existing comparison markers. `worker-footprint.json` records phase totals, target sizes, precache evidence, fog configuration, geometry buffer deltas, worker boot epochs and the restored corpse ID. A missing ready or teardown marker fails the profile even if the native-save assertions passed. The geometry comparator verifies that ordinary buffers match and checks the removed alternate buffers for both boots.

The storage guard checks free space before staging and at short intervals during the run. At or below 8 GiB free on the system volume it requests graceful cancellation. It also checks the temp and output volumes. The driver keeps its scratch files on the configured workspace volume. A six-minute per-profile limit stops a stalled run through the same owned worker shutdown path. The driver waits for its native-save child to close before considering another profile. No PID is accepted as an input. A failed or canceled run retains its sampled evidence in the output root.

## Reference comparison and verification

- CoP `CApplication::LoadDraw` brackets the standalone loading pass with `Begin` and `End`, and `CRenderDevice::End` releases resources on the final precache tick. For the worker comparison, preserve ordinary precache and measure recurring standalone frames separately. [CoP loading draw](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/x_ray.cpp#L1214-L1228) · [Renderer skip](renderer-skip.md)
- xrRazom retains the standalone loading pass. Its `xrr_mirror_spawn.cpp` also delays renderer registration during precache, and `xrr_perf_probe.cpp` records optional in-engine work spans. The footprint harness pairs closed-log frame evidence with external process samples. [xrRazom loading draw](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/x_ray.cpp#L1605-L1621) · [Pinned references](references.md)
- Monolith retains the standalone pass and uses `CRenderDevice::End` for final texture cleanup, light teardown and sound restoration. The new footprint pair uses the loading-draw markers for both boots alongside the existing offscreen and reduced-precache gates. Native-save still checks combat and stock save recovery separately. [Monolith loading draw](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/x_ray.cpp#L1598-L1614) · [Offscreen experiment](worker-offscreen.md) · [Precache experiment](worker-precache.md)

`node --test test/worker-footprint.test.mjs test/worker-offscreen.test.mjs test/worker-precache.test.mjs test/worker-renderer-fog.test.mjs test/worker-fast-geometry.test.mjs` passed 13 tests. The private sampler was also exercised against an owned PowerShell process. No game was launched while adding the driver. The Windows run with `--fog-bypass` completed all eight boots including four combat saves, four corpse restores and eight normal exits. These are sampled high-water marks for each process in MiB.

| Profile | Fresh private | Restored private | Fresh working set | Restored working set |
| --- | ---: | ---: | ---: | ---: |
| WARP | 10,593 | 10,644 | 3,849 | 3,918 |
| Alternate mesh buffers disabled | 10,565 | 10,653 | 3,801 | 3,898 |
| Same mesh settings at 640 × 360 | 10,490 | 10,535 | 3,753 | 3,797 |
| Fog bypass only | 10,595 | 10,677 | 3,853 | 3,954 |

Changing only the surface size in the two mesh runs reduced the sampled private peak by 75 MiB fresh and 118 MiB restored. Both fog boots reported disabled with the option configured. This one pass supplies no evidence of a fog memory saving. All variants retained a software DX11 device.

The loading-draw follow-up passed 16 offline tests, including both build pins, profile isolation, owned PID matching and distinct closed log fixtures for fresh and restore. The supplied build compiled in CI. On Windows the [native comparison](worker-load-draw.md) passed. The skip variant avoided 26 device calls in each boot. Peak private memory in MiB was 10,518 control versus 10,544 skip on fresh startup through shutdown and 10,557 versus 10,544 on restore.

Nine focused offline tests passed for the detail-graphics follow-up and existing comparisons. The checks cover the verified build pin, profile isolation, native PID matching and separate fresh and restore resource comparisons. The Windows comparison recorded a fresh private peak of 10,587 MiB for the control and 10,539 MiB for the candidate. Restored peaks were 10,666 and 10,634 MiB. Working sets peaked at 3,841 versus 3,788 MiB fresh and 3,928 versus 3,900 MiB restored. See [resource counts](worker-detail-graphics.md).

Before follow-ups, recheck both multiplayer references and pinned Monolith under [AGENTS.md](../AGENTS.md). Keep the worker assets, executable, license and native evidence in the disposable private roots.
