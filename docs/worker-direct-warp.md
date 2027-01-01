# Offscreen WARP without an engine-owned DXGI factory

The `draw360` footprint report for build `53154018543` verified that the loading-draw experiment bypassed 26 device attempts on fresh boot and 26 on cold restore. Both profiles completed the native save and restore gates at 1264 × 681 and feature level B100. Sampled private memory remained around 10 GiB in both profiles. The later fresh-load phase still submitted its 28 precache-protected frames. The next cut removes explicit adapter setup on the offscreen boot path, independently of the remaining frame and asset work. [Footprint measurement](worker-footprint.md#focused-loading-draw-comparison) · [Existing offscreen evidence](worker-offscreen.md#build-and-runtime-checks)

With `ZONEM_WORKER_DIRECT_WARP=1`, the offscreen worker takes the adapter from its own `D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, ...)` result. The renderer never creates its own DXGI factory or calls `EnumWarpAdapter` on that path. It still acquires `IDXGIAdapter1` from the device and verifies the software flag before using `CHW::m_pAdapter` for the existing capability and description reads. The candidate uses the same feature-level list and creation flags as the control. A failed request, missing software identity, missing device interface, or unexpected factory or output aborts through the existing offscreen failure path.

## Source comparison

- CoP's DX10 backend first creates a DXGI factory and enumerates an adapter. The `DEDICATED_SERVER` frame guards remove render submission but do not supply an alternate implementation of that backend. The ZoneM cut is limited to factory and adapter selection for a worker that already uses a private target. [CoP DXGI bootstrap](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderDX10/dx10HW.cpp#L64-L129) · [CoP dedicated frame loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L235-L354)
- xrRazom retains a renderer-owned factory, hardware request and factory-created HWND swap chain. That factory serves ordinary client presentation. The direct WARP route requires the existing worker-only offscreen and WARP gates before changing device order. [xrRazom factory selection](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderDX10/dx10HW.cpp#L149-L257) · [xrRazom device and chain](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderDX10/dx10HW.cpp#L551-L599)
- Pinned Monolith's `CHW::CreateDevice` reads the adapter description before selecting formats and dimensions. The direct route requests the device once, verifies and retains its adapter before those reads, and later installs the same device and context interfaces. Existing WARP mode already avoids display outputs, and the offscreen patch skips chain creation, fullscreen transitions and chain resizing. References to the adapter for capabilities and optional diagnostics still have a valid owner. `DestroyD3D` already releases an optional factory. [Monolith adapter description](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderDX10/dx10HW.cpp#L299-L403) · [Monolith teardown](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderDX10/dx10HW.cpp#L283-L297) · [ZoneM WARP device and adapter](worker-software.md) · [Offscreen reset and teardown](worker-offscreen.md#what-the-patch-changes)

The change removes the engine's factory object and explicit adapter selection. The Windows WARP and D3D11 runtime still depends on DXGI internally. The hidden window, desktop setup, private targets, model uploads, native scene resources and CPU-facing renderer interfaces remain in the worker. A separate noninteractive run is still required to establish desktop independence.

## Integrate and verify

Use a private checkout at Monolith `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` with the existing worker and offscreen stack already applied. This transformer verifies the full LF-normalized offscreen `dx10HW.cpp` hash at that pin. Its only edit target is that file. In CI the corresponding command would run after the other worker transforms and before compilation in the experimental worker branch.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$directWarpSource = 'E:\ZoneM\.local\monolith-worker-direct-warp-checkout'
node native/worker-direct-warp.mjs $directWarpSource
node native/worker-direct-warp.mjs $directWarpSource --apply
Push-Location -LiteralPath $directWarpSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

Run the same disposable `node harness/native-save.mjs GAME NEW_WORKER --combat` case in each mode. Use the same build and windowed SDR settings. Set `ZONEM_WORKER_SOFTWARE=1`, `ZONEM_WORKER_OFFSCREEN=1`, and `ZONEM_WORKER_PRECACHE=1` in both. Keep the other experiments at the same settings. Set `ZONEM_WORKER_DIRECT_WARP=0` for the measured explicit-adapter control and `1` for the driver-selected candidate. The unset flag selects the existing boot path without new markers. The launcher supplies worker mode.

Keep one closed engine log per boot and compare fresh to fresh and restore to restore. The dedicated analyzer verifies a single ordered request, a real software device, and the resulting engine factory ownership. It also verifies that the control selected its adapter explicitly, that both processes reached steady simulation and normal teardown, and that the feature level and private target sequence match. The native-save scenario separately checks combat, save, cold restore and cleanup. Repeat with a stock map transition or reset before relying on the path for longer sessions.

```powershell
node harness/worker-direct-warp.mjs E:\scratch\direct-warp-control-fresh.log E:\scratch\direct-warp-candidate-fresh.log
node harness/worker-direct-warp.mjs E:\scratch\direct-warp-control-restore.log E:\scratch\direct-warp-candidate-restore.log
```

The nine focused offline tests passed against the pinned worker stack and synthetic captures. They verify the transform anchors, untouched neighboring sources, link and drift refusal, adapter verification order, and mismatched evidence rejection. The [Windows worker build](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53163446823) compiled and its executable is pinned for the [fresh and restore comparisons](worker-footprint.md). Both native comparisons remain pending.
