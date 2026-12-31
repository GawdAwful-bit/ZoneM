# Skip intermediate DX11 worker precache draws

This experiment removes ordinary DX11 frame submission from eligible **middle** ticks of a worker's precache countdown. The loading queue and its separate `CApplication::LoadDraw()` path still run normally. A successful ready-level device frame must occur before bypass starts. The final tick always runs through `Begin()`, scene dispatch, and `End()` with the original cleanup. [Hidden worker mode](worker-mode.md) · [DX11 startup probe](renderer-worker.md)

## Why the countdown stays intact

- Vanilla CoP PvP zeros the countdown in its dedicated build. Its graphical path decrements once in `End()` and uses zero for gamma, temporary-light, audio, and resource cleanup. The worker keeps that graphical completion path and advances only already-eligible intermediate frames elsewhere. [PvP precache initialization](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L207-L228) · [PvP precache completion](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L109-L145)
- xrRazom still decrements in `End()`, and its game-persistent callbacks recognize precache values of 5, 2 and 0. The pinned Monolith ALife scheduler also treats positive precache as a separate switching phase. ZoneM advances one tick after each corresponding game frame, so those values remain visible to the unchanged frame callbacks. [xrRazom cleanup](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/device.cpp#L127-L177) · [xrRazom game callbacks](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/GamePersistent.cpp#L677-L734) · [Monolith ALife update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_update_manager.cpp#L94-L103)
- Pinned Monolith sets `g_appLoaded` when the loading references close and runs separate draw calls during loading. The load-screen callback marks `g_bootComplete` when it releases loading shaders. ZoneM leaves that registration and teardown intact. Its ordinary frame still runs clocks, camera transforms, the precache sweep, bone calculations and the game task. The CPU step is after the task join and rechecks the active plan, countdown, level readiness and loading state. [Load callbacks](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/x_ray.cpp#L1536-L1616) · [Frame scheduling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/device.cpp#L396-L623) · [Load screen registration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/device.cpp#L993-L1020)

The bypass requires an active, ready level, `g_appLoaded`, an empty loading queue, a closed main menu, an unpaused simulation, and no active render begun. Each new `PreCache()` request disarms it until a ready device frame completes. The skipped frame uses the existing deferred text cleanup and worker pacing. Sound remains muted while the countdown advances. The original final `End()` restores audio, removes the temporary precache light, updates gamma, and releases necessary textures before ending the frame.

## Apply and build

Use a fresh private Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. Apply the existing ZoneM worker patch first. The new transformer verifies the pin and full worker source set, checks all anchors, and atomically replaces only `src/xrEngine/device.cpp` in apply mode. The reference checkout, linked paths, and local source drift are rejected. Use a separate candidate build from the scene-dispatch experiment, which edits the same file. [Build requirements](engine.md#minimum-build-sequence)

```powershell
$precacheSource = 'E:\scratch\monolith-worker-precache'
node native/worker-mode.mjs $precacheSource --apply
node native/worker-precache.mjs $precacheSource
node native/worker-precache.mjs $precacheSource --apply
Push-Location -LiteralPath $precacheSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

Place `_build/_game/bin_dbg/AnomalyDX11.exe` and its upstream license in a disposable authorized content copy. The worker launcher sets `ZONEM_WORKER_MODE=1`. In that R4 worker, set `ZONEM_WORKER_PRECACHE=0` for the measured stock countdown, or `ZONEM_WORKER_PRECACHE=1` for the bypass. An unset or unrecognized value retains the existing behavior without experiment records.

```powershell
$precacheGame = 'E:\scratch\worker-precache-game'
try {
    $env:ZONEM_WORKER_PRECACHE = '0'
    node harness/native-save.mjs $precacheGame E:\scratch\precache-control-run --combat
    if ($LASTEXITCODE) { throw 'Precache control failed' }
    $env:ZONEM_WORKER_PRECACHE = '1'
    node harness/native-save.mjs $precacheGame E:\scratch\precache-bypass-run --combat
    if ($LASTEXITCODE) { throw 'Precache bypass failed' }
} finally {
    Remove-Item Env:ZONEM_WORKER_PRECACHE
}
```

Compare closed logs from equivalent process runs. The combat harness reopens the save in a new process, so retain each earlier log before the next process can overwrite it. Use separate logs for cold boot and restored boot. A map transition and device reset are follow-up cases for this experiment.

```powershell
node harness/worker-precache.mjs E:\scratch\precache-control.log E:\scratch\precache-bypass.log --require-verified
```

The analyzer checks contiguous per-plan countdowns, rejects CPU steps before any device step or on the final tick, and distinguishes replaced plans from completed ones. Its gate requires both runs to reach steady worker mode and a completed bypass plan with CPU steps and a same-size completed control plan. `bypassedDeviceTicks` counts removed ordinary precache frame boundaries in those plans. Loading draws are still reported as device steps when they advance the countdown. The game harness verifies native population, combat and save/reopen separately from the log gate.

## Remaining dependencies

The worker still creates its true DX11 device, HWND and swap chain. R4 resource uploads, loading draws, first ready and final precache frames, and later cleanup can still use the GPU. CPU-only countdown steps bypass the ordinary scene and device frame boundary. They do not measure GPU activity in the rest of the process. Reduced camera-sweep drawing can also reduce GPU shader and texture warmup. Compare live boot, lighting-sensitive play, transitions, and save recovery before considering broader coverage. [Graphics dependency boundaries](native-engine.md#boundaries-in-the-pinned-source)

## Verification

`node --test test/worker-precache.test.mjs test/worker-mode.test.mjs` passed all 6 tests on Windows. The source tests use pinned blobs in a disposable checkout and verify the initial and final device-frame guards, the task-join placement, cleanup and refusal of drift or linked files. Synthetic records cover measured replacement, missing progress and invalid countdowns. The candidate has not been compiled or run in Monolith.
