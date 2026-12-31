# Remove the temporary DX11 capability device from worker startup

The hidden Monolith worker already skips steady-state drawing and presentation. This experiment removes an earlier DX11 allocation. The static R4 build runs a temporary compatibility test while populating its renderer list. The test creates a separate Win32 window, hardware device and swap chain, then releases them. The worker can defer that compatibility decision to its normal R4 device creation. The standard renderer attachment, real device, resource initialization, native lighting, precache and simulation paths remain in use. [Hidden worker mode](worker-mode.md) · [Startup call map](renderer-worker.md)

## Source decisions

| Reference | What the source does | How the experiment uses it |
| --- | --- | --- |
| Vanilla CoP PvP | `CreateRendererList` loads separate renderer DLLs, queries their support, and uses results to choose among backends. R4's startup test creates a temporary hardware device and HWND-backed chain and releases them. | Keep enumeration intact on normal clients. Scope deferral to the single static renderer in the pinned R4 worker build. [Renderer selection](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/EngineAPI.cpp#L188-L281) · [Temporary device](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L105) |
| xrRazom | Static R4 attaches before running `SupportsDX11Rendering`. Its compatibility check uses temporary COM objects and a test window. The probe destroys those objects before returning. | Preserve R4 attachment and defer only the capability invocation. Retain the co-op reference's separation between renderer enumeration and live device state. [Static R4 enumeration](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/EngineAPI.cpp#L381-L424) · [Temporary device](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L105) |
| Pinned Monolith | The build permits one static renderer. `CreateRendererList` tests R4 support early, and `Startup` later calls `Device.Create()`. The actual DX11 backend requests a hardware device and calls `CreateSwapChainForHwnd` separately. | Use the normal device path as the authoritative check. The opt-in can move a driver or capability failure to that later path. The normal fatal-error handling still applies. [Static renderer and enumeration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/EngineAPI.cpp#L49-L87) · [Real startup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/x_ray.cpp#L645-L680) · [Hardware device and chain](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderDX10/dx10HW.cpp#L552-L585) |

## Build and run a disposable comparison

Use a private Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` with the normal DX11 build inputs. Apply the full ZoneM worker patch first. The second transformer verifies that patch and changes only `src/xrEngine/EngineAPI.cpp`. Its default invocation is read-only. `--apply` rejects the reference checkout, source drift and linked paths. Build this separately from the other renderer experiments so the startup effects remain attributable. [Build prerequisites](engine.md#minimum-build-sequence)

```powershell
$dx11ProbeSource = 'E:\scratch\monolith-worker-dx11-probe'
node native/worker-mode.mjs $dx11ProbeSource --apply
node native/worker-dx11-probe.mjs $dx11ProbeSource
node native/worker-dx11-probe.mjs $dx11ProbeSource --apply
Push-Location -LiteralPath $dx11ProbeSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

Place `_build/_game/bin_dbg/AnomalyDX11.exe` and the upstream license in an isolated authorized content copy. The normal worker launcher sets `ZONEM_WORKER_MODE=1` on its child. In that worker, exact value `0` for `ZONEM_WORKER_DX11_PROBE` measures the ordinary capability call and exact value `1` defers it. An unset or unrecognized value leaves ordinary startup in place. Leave `-perfhud_hack` unset because its existing path does not call the capability probe.

```powershell
$dx11ProbeGame = 'E:\scratch\worker-dx11-probe-game'
try {
    $env:ZONEM_WORKER_DX11_PROBE = '0'
    node harness/native-save.mjs $dx11ProbeGame E:\scratch\dx11-control-worker --combat
    if ($LASTEXITCODE) { throw 'Control worker failed' }
    $env:ZONEM_WORKER_DX11_PROBE = '1'
    node harness/native-save.mjs $dx11ProbeGame E:\scratch\dx11-bypass-worker --combat
    if ($LASTEXITCODE) { throw 'Bypass worker failed' }
} finally {
    Remove-Item Env:ZONEM_WORKER_DX11_PROBE
}
```

Compare like-for-like closed `xray_*.log` files. Both control and bypass have an initial boot and a save reload in this scenario. Keep each initial log before a restart if you need it separately. The combat scenario verifies a native hit and corpse persistence after reload. Record a normal light-sensitive AI or co-op scenario separately if validating gameplay lighting. [Native worker test evidence](worker-mode.md#native-runtime-verification)

```powershell
node harness/worker-dx11-probe.mjs E:\scratch\dx11-control.log E:\scratch\dx11-bypass.log --require-verified
```

The comparator requires a successful control probe, exactly one attempted capability call in control and zero in bypass, and ordered main-loop, precache cleanup and steady-worker markers in both logs. `controlTestElapsedMs` is the approximate elapsed time spent in the isolated control test using `GetTickCount64`. It does not measure total startup savings. Driver initialization can move from the temporary call to real device creation, and the test does not benchmark GPU execution.

The real worker still requires a desktop HWND, display and adapter setup, a hardware device, swap chain, and GPU resources during loading. A further renderer-free cut must supply the CPU-facing resource interfaces used by native actors, collision and skeletons, supply simulation-relevant lighting independently of rendering, and preserve precache state transitions without a GPU frame. Full boot and shutdown in a noninteractive session remain the acceptance check. [Engine blockers](native-engine.md#boundaries-in-the-pinned-source)

## Verification

`node --test test/worker-dx11-probe.test.mjs test/worker-mode.test.mjs` passed all 6 tests on Windows. Tests use actual pinned blobs in a disposable Git worktree layout and synthetic logs. They verify that only the existing R4 capability call is replaced, that normal startup and the worker patch are preserved, and that malformed, incomplete and mixed captures cannot pass the comparison gate. The [Windows build](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52936825615) subsequently passed. Two independent runs of `harness/native-save.mjs --combat` with the same verified worker binary passed the native combat, save, restore and stand-in cleanup checks. The log comparator verified one 62 ms capability call in control and zero calls in bypass. Both reached the main loop, precache and steady simulation. This measures one call on this host. Total startup time and renderer-free operation remain unverified.
