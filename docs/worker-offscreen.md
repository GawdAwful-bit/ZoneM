# DX11 WARP worker without a swap chain

This opt-in replaces the presenting WARP worker's swap-chain buffer with a private `R8G8B8A8_UNORM` D3D11 render target. The depth view, R4 render passes, load draws, simulation, and original precache completion still use the existing D3D11 device. The hidden Win32 window and desktop initialization remain. [Presenting WARP worker](worker-software.md)

## What the patch changes

| Boundary | Offscreen behavior |
| --- | --- |
| Temporary capability test | Returns before loading the test DLL, creating its HWND, or requesting its combined device and chain. If the separate renderer-list bypass is active, neither test path runs. |
| Real device and targets | Requires the explicit WARP worker option before device creation. Keeps the WARP adapter identity check. Creates color and depth views without creating a swap chain or setting a swap-chain color space. The render-target view owns the color texture. |
| Frame and acquisition | Checks `GetDeviceRemovedReason` in place of test Present. A lost device exits with a diagnostic because the existing view reset cannot recreate it. End retains screenshots and ShaderBus polling, but omits Present. |
| Reset and teardown | Recreates color and depth views on reset without resizing a chain. Both activation handlers require a non-null chain before changing fullscreen state. Monitor switching returns false, presentation gamma is already bypassed by the WARP patch, and teardown releases views and the device with a null chain. |
| Late texture consumers | Redirects synchronous render-to-target copies, async screenshot staging, and ShaderBus backbuffer readbacks to the private color texture. Each caller releases the acquired reference. |

There is no software-to-hardware or offscreen-to-presenting fallback. On an ordinary Windows client or when the experiment flag is absent, the current presenting branch remains selected. The worker's D3D11 and software flags are independent of the optional precache bypass.

## Reference decisions

- Vanilla CoP's hardware backend obtains buffer zero and creates the render-target view from it, then presents through the renderer device. Its R4 combine also references the chain for screenshot capture. The private texture replaces this buffer ownership contract and keeps the depth view. [CoP hardware views](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderDX10/dx10HW.cpp#L1005-L1037) · [CoP Present](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRender/dxRenderDeviceRender.cpp#L327-L345)
- xrRazom retains the D3D11 backbuffer view contract and uses test Present to check device state. Its real renderer and gameplay still use the device when the frame finishes. The experiment keeps D3D11 frame completion and changes the device health query and the source of the color texture. [xrRazom views](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderDX10/dx10HW.cpp#L1463-L1493) · [xrRazom device state](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRender/dxRenderDeviceRender.cpp#L425-L461)
- The pinned Monolith adds late ShaderBus and R4 readback consumers and still performs monitor and surface operations separately. The transformer checks the exact presenting WARP source as its starting point, including its gamma and HDR exclusions. [Monolith device reset and teardown](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderDX10/dx10HW.cpp#L714-L876) · [ShaderBus readback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRender/dxRenderDeviceRender_bus.cpp#L149-L176) · [Render-to-target](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r4_R_render.cpp#L556-L578) · [Async screenshots](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRenderPC_R4/r4_rendertarget_phase_combine.cpp#L12-L39)

## Fixed offscreen size

Set `ZONEM_WORKER_SMALL_SURFACE=1` for a single experimental offscreen WARP worker to use 640 × 360 for both the mode list and the private color and depth targets. The mode and resolution selectors skip the client rectangle in this case. With the flag absent the renderer retains its window-based sizing. This experiment leaves the hidden HWND, Windows device setup and ordinary player resolutions in place.

CoP calls `CHW::selectResolution` at device creation and reset. Both xrRazom and pinned Monolith query the live window in this selector and consult the video mode list first. The existing WARP patch also used the client rectangle to create the list. Both sites now share one size, only in the opt-in worker. [CoP DX10 hardware](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderDX10/dx10HW.cpp#L278) · [xrRazom resolution selector](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderDX10/dx10HW.cpp#L956) · [Pinned Monolith selector](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderDX10/dx10HW.cpp#L956)

In the test below, compare two runs differing only in that flag. Require `smallSurface: true` in the candidate report. The verifier rejects any target that changes size after the fixed-size marker. The pinned patch tests and synthetic reset test cover selection and verification. Live memory, device reset and gameplay checks remain open.

## Build and runtime checks

The pinned build workflow applies the transform to the experimental worker. Both WARP and offscreen rendering require explicit runtime flags.

Apply on a fresh private checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. The compatibility probe and intermediate precache transformations are optional and precede the software transformation when used. The offscreen transformer verifies the full worker and software sources, refuses the local reference and linked target files, and preflights all six edits before writing. Use the existing DX11 build command after apply. [Toolchain and compiler command](engine.md#minimum-build-sequence)

```powershell
$offscreenSource = 'E:\ZoneM\.local\monolith-offscreen-ci'
node native/worker-mode.mjs $offscreenSource --apply
node native/worker-dx11-probe.mjs $offscreenSource --apply
node native/worker-precache.mjs $offscreenSource --apply
node native/worker-software.mjs $offscreenSource --apply
node native/worker-offscreen.mjs $offscreenSource
node native/worker-offscreen.mjs $offscreenSource --apply
```

Use the built DX11 executable and upstream license in an authorized disposable content copy. The normal harness enables `ZONEM_WORKER_MODE=1` in the worker process. Enable `ZONEM_WORKER_SOFTWARE=1` and `ZONEM_WORKER_OFFSCREEN=1` together. Keep windowed SDR. For the first offscreen run, use the ordinary precache mode so the probe observes the original loading and frame lifecycle. Compare against the same build with `ZONEM_WORKER_OFFSCREEN` unset or `0` and the presenting WARP path enabled. [Native harness](worker-mode.md#native-runtime-verification) · [Resource preflight](native-resources.md)

```powershell
$env:ZONEM_WORKER_SOFTWARE = '1'
$env:ZONEM_WORKER_PRECACHE = '0'
$env:ZONEM_WORKER_OFFSCREEN = '1'
try {
    node harness/native-save.mjs E:\scratch\offscreen-probe-game E:\ZoneM\.local\offscreen-native-run --combat
    if ($LASTEXITCODE) { throw 'Offscreen native worker failed' }
} finally {
    Remove-Item Env:ZONEM_WORKER_SOFTWARE, Env:ZONEM_WORKER_PRECACHE, Env:ZONEM_WORKER_OFFSCREEN
}
node harness/worker-offscreen.mjs E:\ZoneM\.local\offscreen-closed-engine.log --require-ready
```

The comparator reads one closed log per worker process. Retain the first log before a save/reopen run can replace it. It requires the actual software-device marker, a private target, a completed offscreen End, steady worker progress, and graceful destruction. A temporary capability or presenting-chain marker invalidates the capture. If the prior renderer-list bypass is set, the optional `capability-skipped` marker is absent. If it is unset, that marker proves the guard at the temporary test itself ran. The native save harness checks combat and persistence separately.

`node --test test/worker-offscreen.test.mjs` passed both tests. They apply the complete stack to a small private source fixture in a temporary directory and use actual Git blobs and synthetic logs only. [All four pinned builds passed](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52969731044). The downloaded worker matched the archive digest and the build's executable hash. Two Windows offscreen runs restored the same native death and removed the target proxy after restart. The ordinary precache control shut down before the steady-worker marker, so the readiness gate failed. With `ZONEM_WORKER_PRECACHE=1`, the closed restore log passed `--require-ready`. It reported a 1264 × 681 private surface, feature level B100, a completed frame, steady simulation and teardown without an offscreen error. A control process sample reached 14.7 GiB of private memory, so this path is experimental. Drawable resize remains unverified. Screenshot and readback parity still need live tests. Removing DXGI adapter selection, desktop setup, the hidden HWND, and renderer-backed resources remains separate work.
