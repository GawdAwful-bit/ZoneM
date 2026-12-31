# DX11 worker scene-dispatch experiment

This experiment isolates the normal scene and statistics callbacks after a worker has loaded a playable level. The normal DX11 `Begin()` and `End()` still run. The same build has an observation mode that keeps scene callbacks active, so both runs exercise the same device and simulation frame paths. The existing hidden-worker path remains the default when the experimental variable is unset. [Existing worker mode](worker-mode.md) · [Startup dependency probe](renderer-worker.md)

## Source comparison

- Vanilla CoP PvP excludes the render block in its dedicated build while preserving primary frame callbacks and the secondary-thread wait. Its ordinary `End()` decrements precache. The experiment uses the narrower scene-dispatch boundary and keeps `End()` for the native ALife worker. [PvP frame loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L263-L326) · [PvP precache](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L109-L138)
- xrRazom still pairs `Begin()` and `End()` around co-op render callbacks and joins the separately scheduled tasks afterward. Its `End()` releases precache resources, restores sound, and invokes the backend. ZoneM keeps the same calls and ordering, including the pinned target's font cleanup after a skipped dispatch. [xrRazom render block](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/device.cpp#L586-L626) · [xrRazom precache](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/device.cpp#L125-L169)
- Pinned Monolith services pending load callbacks before the ordinary frame, advances `FrameMove()`, starts the game task and joins secondary work after render. The candidate skips only after a successful `Begin()` on a ready, unpaused level outside the main menu, with an empty load queue and precache at zero. It checks those conditions again immediately before dispatch because device reset can restart precache. `OnFrameSkipped()` runs after the game task joins. [Monolith load and frame loop](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/device.cpp#L396-L638) · [UI cleanup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/GamePersistent.cpp#L1108-L1112)

## Apply and compile

Use a fresh disposable Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` and apply the existing ZoneM worker transformer first. The experiment then verifies the complete worker patch and changes only `src/xrEngine/device.cpp`. The first invocation is read-only. The transformer refuses the pinned reference, unsupported revisions, drift, and linked source paths. This experiment and the startup dependency probe use separate disposable builds. [Toolchain and prerequisites](engine.md#minimum-build-sequence)

```powershell
$sceneProbeSource = 'E:\scratch\monolith-renderer-skip'
node native/worker-mode.mjs $sceneProbeSource --apply
node native/renderer-skip.mjs $sceneProbeSource
node native/renderer-skip.mjs $sceneProbeSource --apply
Push-Location -LiteralPath $sceneProbeSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw "DX11 build failed in $sceneProbeSource" }
} finally {
    Pop-Location
}
```

Use `_build/_game/bin_dbg/AnomalyDX11.exe` and its upstream license in a disposable authorized game copy. The worker launcher sets `ZONEM_WORKER_MODE=1` for its child. The experimental variable is active only in an R4 worker. Exact value `0` observes ordinary scene dispatch. Exact value `1` skips ordinary scene dispatch and statistics. Both modes keep the worker's 16 ms minimum steady frame interval and the DX11 frame boundary. [Disposable combat and save scenario](worker-mode.md#native-runtime-verification)

```powershell
$sceneProbeGame = 'E:\scratch\renderer-skip-game'
try {
    $env:ZONEM_RENDERER_SKIP = '0'
    node harness/native-save.mjs $sceneProbeGame E:\scratch\renderer-observe-run --combat
    if ($LASTEXITCODE) { throw 'Observation worker failed' }
    $env:ZONEM_RENDERER_SKIP = '1'
    node harness/native-save.mjs $sceneProbeGame E:\scratch\renderer-skip-run --combat
    if ($LASTEXITCODE) { throw 'Skip worker failed' }
} finally {
    Remove-Item Env:ZONEM_RENDERER_SKIP
}
```

Analyze one closed engine log per run. The save harness restarts its worker, so preserve the first log before a restart if you need both captures. The restored worker waits 4.5 seconds during the combat scenario, which gives it time to report sustained post-load progress. Use the `--live` variant for separate live-save rotation and interruption evidence. The forced-exit log is expected to lack a finish record.

```powershell
node harness/renderer-skip.mjs E:\scratch\renderer-observe.log --require-verified
node harness/renderer-skip.mjs E:\scratch\renderer-skip.log --require-verified
```

## Interpret the capture

The engine writes a zeroed start record, counters every 120 completed ordinary frames, and a finish record after the final secondary-task join. An accepted `Begin()` and a returned `End()` count a device frame for the ordinary loop. Standalone loading draws can still decrement precache outside that loop. `precacheCompletions` counts return from precache cleanup, and `loadPumps` counts completed cycles through the loading-event path. The gate requires a normal finish, matched update and join counts, paired device frame boundaries, loading and precache evidence, and at least 120 steady scene dispatches in observe mode or 120 steady skips in skip mode. A failed gate can also reflect an abbreviated run or a device that repeatedly declined `Begin()`.

The gate checks engine call boundaries. Use the combat and save/reopen scenario to verify gameplay behavior. DX11 initialization, presentation, and readbacks are still reachable. `End()` can present without a scene submission, so a skipped dispatch cannot establish GPU-free operation. `CRender::Render()` also handles first-frame reset work and periodic texture eviction. Exercise a map transition and a device reset before relying on this boundary. The next renderer-free step needs replacements for the HWND and hardware boot paths, the backend frame boundary, and the CPU-facing subset of renderer assets and animation. [Device presentation and readback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRender/dxRenderDeviceRender.cpp#L543-L613) · [R4 reset and texture work](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r4_R_render.cpp#L114-L134)

## Verification

`node --test test/renderer-skip.test.mjs test/worker-mode.test.mjs` passed all 6 tests on Windows. The transformer was exercised against actual pinned blobs in a disposable checkout and the resulting source was checked for loading, frame and cleanup boundaries. The log fixtures cover both modes, incomplete and contradictory records, and CLI status codes. The experiment has not been compiled or run in the engine.
