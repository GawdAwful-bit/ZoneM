# Experimental WARP DX11 worker

The pinned R4 worker can opt into a software-adapter candidate. It keeps the hidden Win32 window, DXGI swap chain, R4 renderer, and native simulation. The real device uses the adapter returned by `IDXGIFactory4::EnumWarpAdapter` with `D3D_DRIVER_TYPE_UNKNOWN`, the driver selection for an explicit adapter. It verifies the software flag and the actual device adapter's identifier before creating the swap chain. A hardware adapter or a hardware-selected display output is not needed by this branch. Windows desktop, DXGI, and windowed presentation are still required.

## Reference decisions

- Vanilla CoP PvP's R4 capability check creates a temporary hardware D3D11 device and chain. Its real DX11 creation passes a null adapter and a separately chosen driver type even though the surrounding code has enumerated adapters. A successful capability check therefore cannot identify the actual device. The candidate traces and selects those paths independently. [PvP capability test](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L105) · [PvP real device](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderDX10/dx10HW.cpp#L330-L356)
- xrRazom retains the temporary hardware test and creates the actual hardware device separately before `CreateSwapChainForHwnd`. Its output list expects an `IDXGIOutput`. The worker's software branch provides the existing window's client size as the sole video mode and avoids output-dependent fullscreen changes. [xrRazom capability test](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderPC_R4/r2_test_hw.cpp#L22-L105) · [xrRazom real device](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderDX10/dx10HW.cpp#L556-L585)
- Pinned Monolith selects a monitor adapter in `CHW::CreateD3D`, then requests a hardware device with a null adapter. The WARP branch returns before PerfHUD or monitor-adapter enumeration and validates the software adapter before normal resource creation. It keeps resize-buffer and view handling. The windowed SDR branch avoids display-mode switching, color-space overrides and desktop gamma queries. It also bypasses optional Streamline and FSR initialization and uses the existing native-resolution fallback. [Adapter selection](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderDX10/dx10HW.cpp#L137-L237) · [Device and chain](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderDX10/dx10HW.cpp#L551-L612) · [Desktop gamma](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRender/xr_effgamma.cpp#L6-L23) · [Optional upscalers](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r4.cpp#L546-L569)

The [native build matrix](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52946289163) compiled all four configurations. The downloaded worker passed the archive hash, executable and license checks. The native startup checks below cover this artifact.

## Build a disposable candidate

Use a private checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. Apply the worker patch first and this patch last. The two middle transforms are optional. The WARP transformer verifies the complete worker tree, including the exact supported precache edit when present, and verifies each touched R4 blob before writing. The reference checkout, changed files, and linked sources are refused. Only the worker in the native build matrix includes the transform. Hardware remains the default. [Native build prerequisites](engine.md#minimum-build-sequence)

```powershell
$softwareSource = 'E:\scratch\monolith-worker-software'
node native/worker-mode.mjs $softwareSource --apply
node native/worker-dx11-probe.mjs $softwareSource --apply
node native/worker-precache.mjs $softwareSource --apply
node native/worker-software.mjs $softwareSource
node native/worker-software.mjs $softwareSource --apply
Push-Location -LiteralPath $softwareSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

Use `_build/_game/bin_dbg/AnomalyDX11.exe` and its upstream license in an isolated authorized content copy. The normal worker launcher sets `ZONEM_WORKER_MODE=1`. In that worker, exact value `0` for `ZONEM_WORKER_SOFTWARE` logs the hardware control and exact value `1` selects WARP. An unset or unrecognized value preserves ordinary behavior. WARP requires the worker's windowed SDR layout. It reports and exits on failed software-adapter selection, identity, or windowed swap-chain setup, without falling back to a hardware device.

If the separate renderer-list probe executes, WARP mode asks for `D3D_DRIVER_TYPE_WARP` on that temporary device. If `ZONEM_WORKER_DX11_PROBE=1`, the existing worker preference defers the temporary test, and the real WARP device still has to pass the adapter check. For the first runtime comparison, keep `ZONEM_WORKER_PRECACHE=0` in both runs to observe the ordinary precache. Test its bypass separately after the control and WARP boot paths work. [Compatibility device experiment](worker-dx11-probe.md) · [Precache experiment](worker-precache.md)

```powershell
$softwareGame = 'E:\scratch\worker-software-game'
try {
    $env:ZONEM_WORKER_DX11_PROBE = '1'
    $env:ZONEM_WORKER_PRECACHE = '0'
    $env:ZONEM_WORKER_SOFTWARE = '0'
    node harness/native-save.mjs $softwareGame E:\scratch\dx11-control --combat
    if ($LASTEXITCODE) { throw 'Hardware control failed' }
    $env:ZONEM_WORKER_SOFTWARE = '1'
    node harness/native-save.mjs $softwareGame E:\scratch\dx11-warp --combat
    if ($LASTEXITCODE) { throw 'WARP worker failed' }
} finally {
    Remove-Item Env:ZONEM_WORKER_SOFTWARE, Env:ZONEM_WORKER_DX11_PROBE, Env:ZONEM_WORKER_PRECACHE
}
```

Run the resource preflight before live tests. Use a fresh root for each run and keep the closed `xray_*.log` from each process you compare. The save harness restarts workers, so retain the first process's log before it can be overwritten. A host with no hardware adapter can run only the WARP arm and verify it independently. [Windows trial preflight](native-resources.md)

```powershell
node harness/worker-software.mjs E:\scratch\dx11-control.log --require-ready
node harness/worker-software.mjs E:\scratch\dx11-warp.log --require-ready
```

The gate requires the actual device to match the requested hardware or software mode, the chain to initialize, and the worker to reach its steady loop. Temporary capability records cannot satisfy the real-device gate. The native combat fixture checks stock AI and corpse recovery separately. The candidate still needs confirmation of WARP runtime availability on the target Windows image, the required feature level, shader and resource compatibility, and enough CPU and RAM for software drawing during startup. Test reset and cross-map travel as separate cases. Desktop-free deployment still requires replacing the hidden HWND and presentation paths.

## Verification

`node --test test/worker-software.test.mjs` passed all three focused tests on Windows. They use only pinned blobs in a disposable checkout layout and synthetic logs. The source test composes the worker patch, compatibility probe, and precache experiment, verifies the hardware/software branches and checks refusal of drift and linked files. Those source tests alone cannot verify engine startup.

## Native comparison on December 31

The same pinned worker package ran the private combat checkpoint test on Windows in these configurations, with the DX11 capability shortcut enabled. Each trial owns a fresh worker directory and restores a corpse in a second process. All three verified that the dead NPC survived restart and the temporary targeting stand-in was absent. Times include two boots and the harness. These are single observations.

| Adapter | Intermediate precache draws | Elapsed | Steady worker marker on restore |
| --- | --- | ---: | --- |
| Hardware | Standard | 51.7 s | Yes |
| WARP | Standard | 47.4 s | No, test stopped during precache |
| WARP | Reduced | 44.5 s | Yes |

The last case passed `harness/worker-software.mjs --require-ready` on the closed restore log. The adapter was software without an output, feature level B100, with a windowed swap chain and the steady rendering suppression marker. The precache verifier matched a 60-frame plan with 4 device frames and 56 CPU updates. A process sample exceeded 14 GiB of private memory during startup. The combined experiment is not enabled by default. A Windows display stack, GPU-independent machine test, resource measurements and gameplay checks are still relevant. This remains a renderer-backed worker.
