# Pinned DX11 worker startup probe

The current hidden worker skips steady-state drawing after a level is ready and precache finishes. Startup still enters several graphics paths. This probe adds opt-in log markers to the pinned Monolith DX11 build to distinguish those paths and preserve evidence for a future renderer-free worker. The engine continues to make its original calls. [Existing worker mode](worker-mode.md) · [Pinned engine](https://github.com/themrdemonized/xray-monolith/commit/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12)

## Reference decisions

| Reference | Observed behavior | ZoneM decision |
| --- | --- | --- |
| Vanilla CoP PvP | `DEDICATED_SERVER` excludes render submission while the engine still runs frame callbacks and some render-device operations. The DX9 null project still returns an object with the DX9 interface. | Preserve the scheduler seam. Measure the real device and resource interfaces the DX11 ALife worker still calls before choosing replacements. [PvP frame loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L275-L331) · [DX9 null device](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrD3D9-Null/IDirect3D9.cpp#L126-L133) |
| xrRazom | Its co-op engine still creates an HWND. Its hardware capability probe dynamically loads D3D11 and creates a test device and swap chain. Render exclusion in its device loop remains a compile-time branch. | Measure the capability probe separately from the main device, and keep the worker on the existing single-player ALife path during measurement. [xrRazom window startup](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/Device_Initialize.cpp#L37-L80) · [DX11 capability test](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L95) · [Frame loop](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/device.cpp#L586-L637) |

## Apply and build in disposable checkouts

Use two private checkouts at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`, with the pinned submodule and normal DX11 build inputs already available. The probe transformer checks the local pin, validates touched sources against their Git blobs, and preflights the entire patch. The `worker` variant also requires the complete existing worker patch. The local `.local/engine9` reference cannot be an apply target. A second apply fails the source preflight, so use a fresh disposable checkout to repeat the build. [Toolchain and build inputs](engine.md#minimum-build-sequence)

Run from the ZoneM repository. Set the two paths to your disposable Monolith checkouts.

```powershell
$stockProbeSource = 'E:\scratch\monolith-stock-probe'
$workerProbeSource = 'E:\scratch\monolith-worker-probe'
node native/renderer-worker.mjs $stockProbeSource stock
node native/renderer-worker.mjs $stockProbeSource stock --apply
node native/worker-mode.mjs $workerProbeSource --apply
node native/renderer-worker.mjs $workerProbeSource worker
node native/renderer-worker.mjs $workerProbeSource worker --apply

foreach ($probeSource in $stockProbeSource, $workerProbeSource) {
    Push-Location -LiteralPath $probeSource
    try {
        msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
        if ($LASTEXITCODE) { throw "DX11 build failed in $probeSource" }
    } finally {
        Pop-Location
    }
}
```

Use `_build/_game/bin_dbg/AnomalyDX11.exe` from each checkout with its upstream license. Place each build in a separate disposable, authorized content copy and use a fresh worker root for each run. The existing worker launcher passes `ZONEM_WORKER_MODE=1` to its child. The stock control has no worker-mode branch. Set the additional probe variable only in the test shell. [Existing live save and recovery scenario](worker-mode.md#native-runtime-verification)

```powershell
$env:ZONEM_RENDERER_PROBE = '1'
try {
    node harness/native-save.mjs E:\scratch\stock-probe-game E:\scratch\stock-probe-run --live
    node harness/native-save.mjs E:\scratch\worker-probe-game E:\scratch\worker-probe-run --live
} finally {
    Remove-Item Env:ZONEM_RENDERER_PROBE
}
```

Keep a separate closed `xray_*.log` for each process you compare. The recovery scenario restarts the worker, so retain the first log before the next process can overwrite it if you need evidence across the interruption. For intentionally terminated processes, omit `--require-complete` and inspect the recorded prefix of events.

```powershell
node harness/renderer-worker.mjs E:\scratch\stock-probe-engine.log --require-complete
node harness/renderer-worker.mjs E:\scratch\worker-probe-engine.log --require-complete
```

The completeness gate requires the main loop entry, frame update, main loop return, and return from device destruction in order. The reporter keeps only fixed event names and line numbers. It rejects mixed sessions and a mismatched pin. No event count is a measurement of total API calls. Most sites emit once per process and level-load boundaries repeat. Markers before calls show the path was reached. Markers after shutdown and at level readiness show those transitions returned. An unobserved marker gives no assurance about uninstrumented or dynamically loaded code.

## Remaining startup dependencies

- **Desktop and capability enumeration.** `Device.Initialize()` creates the HWND even in the hidden worker. The R4 capability test dynamically loads D3D11 and uses a second test HWND and swap chain. Look for `main-window-create`, `capability-load-d3d11`, and `capability-device-and-chain`. The first renderer-free candidate needs a separate bootstrap that avoids both paths and display enumeration. [Monolith HWND](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/Device_Initialize.cpp#L37-L80) · [R4 probe](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L95)
- **Main device and assets.** The real backend creates its DXGI factory, hardware device and HWND-backed chain and calls the renderer's resource initializer. CPU collision loads separately before the level calls R4 for shaders, visuals and geometry. The geometry upload marker samples one shared buffer creation path. A worker resource backend must retain CPU collision, model metadata, and animated bones consumed by native hits while replacing GPU resource operations. [DX11 hardware creation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderDX10/dx10HW.cpp#L551-L585) · [CPU level load](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/IGame_Level.cpp#L123-L147) · [R4 level load](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r4_loader.cpp#L23-L123)
- **Loading and clocks.** `load-draw`, `present-test` and `present-submit` distinguish paths that may run while the hidden worker starts. `frame-update` records the simulation callback boundary. `steady-render-dispatch` requires a ready level after precache, and `worker-steady-skip` confirms the existing worker branch. A future startup seam must preserve the precache counters, completion callbacks and scheduler when it replaces rendering. [Render and simulation clocks](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/device.cpp#L465-L638) · [Precache and loading](native-engine.md#boundaries-in-the-pinned-source)

After those seams exist, compare both builds on the same native combat, save/reopen and transition cases. Check imports and runtime modules, device and presentation activity, and run the candidate in a noninteractive Windows session before judging renderer-free startup. This probe has no GPU counter, performs no process inspection, and does not cover DLL initialization before the engine logger, every GPU call, or graphics integrations outside the selected sites. [Existing graphics probe](native-engine.md#record-the-existing-dx11-worker)

## CI

The pinned Monolith workflow builds a separate `traced` worker with
these markers. The ordinary worker, control and visual client do not
include them. The validation artifact contains the executable and
upstream license. Use it only in a disposable private game and set
`ZONEM_RENDERER_PROBE=1` for that child process to enable the markers.

## Verification

`node --test test/renderer-worker.test.mjs` passed on Windows. The transformer was exercised against real pinned blobs in disposable stock and worker checkouts. The tests check CRLF preservation, original source recovery after removing inserted statements, the read-only default, and refusal of drift and hard links. Synthetic log tests verify single-session evidence and CLI exit codes. The traced CI build at `511e201` compiled and ran on Windows. Its first interrupted-save trial failed during recovery after level load. There was no diagnostic that pinned the failure to a subsystem. A fresh run restored the same dead stalker and found no active proxy after restoring. The final log passed `--require-complete`. It included hardware device creation, an HWND swap chain, geometry upload, level readiness, loading draws, presentation, frame updates, the worker's steady skip and normal shutdown. There was no steady render dispatch marker. Startup still depends on graphics. The earlier recovery crash remains open.
