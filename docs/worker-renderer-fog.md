# Offscreen worker without R4 fog volumes

The offscreen WARP worker can opt out of R4's GPU volumetric smoke subsystem. Set `ZONEM_WORKER_NO_FOG_VOLUMES=1` with the existing worker, WARP and offscreen flags. The patch overrides the effective startup option in memory before allocation, even if the saved renderer settings enable `r3_volumetric_smoke`. [Offscreen WARP worker](worker-offscreen.md)

## Native boundary

- CoP PvP's R4 uses a renderer option to gate both fluid-manager initialization and level fog volumes. `IGame_Level::Load` handles collision and object loading separately, and `CLevel::OnFrame` runs match object updates. Use the existing renderer switch instead of setting the engine-wide dedicated-server flag, which has broader effects on client and level paths. [CoP option](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderPC_R4/r4.cpp#L272) · [CoP level load](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/IGame_Level.cpp#L96-L138) · [CoP frame](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level.cpp#L579-L607)
- xrRazom retains the same R4 fluid gates. It pumps co-op traffic before object updates in `CLevel::OnFrame` and keeps game object loading and frame registration outside R4. The experiment follows that separation and needs no xrRazom network or entity changes. [xrRazom fog loader](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderPC_R4/r4_loader.cpp#L450-L486) · [xrRazom level load](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/IGame_Level.cpp#L129-L162) · [xrRazom frame](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/Level.cpp#L1159)
- Pinned Monolith consults the option before compiling fluid shaders, creating the six manager-owned 70 × 70 × 70 texture targets and views, or opening `level.fog_vol` to create map volumes. The uninitialized manager's size and destruction calls are already guarded. Its reset and teardown sites stay intact. CPU collision, actors, render sectors and precache remain on their existing paths. [Monolith option and lifecycle](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderPC_R4/r4.cpp#L387) · [Manager initialization](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderDX10/3DFluid/dx103DFluidManager.cpp#L100-L179) · [Native volume loader](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderPC_R4/r4_loader.cpp#L450-L486)

This cuts one subsystem's resource and asset dependencies. The worker still initializes DXGI, D3D11 WARP, a hidden HWND, R4 targets, models, and static level geometry. Weather and other fog and lighting effects have separate paths. Actual memory savings require a native run.

## Isolated patch and build check

Use an explicit private Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. Apply the fog transformer last. Its dry-run checks the checkout pin, offscreen linkage, exact software-patched R4 input and source layout. Apply mode replaces only `src/Layers/xrRenderPC_R4/r4.cpp`. [Build toolchain](engine.md#minimum-build-sequence)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$fogSource = 'E:\ZoneM\.local\monolith-worker-fog-checkout'
node native/worker-mode.mjs $fogSource --apply
node native/worker-precache.mjs $fogSource --apply
node native/worker-software.mjs $fogSource --apply
node native/worker-offscreen.mjs $fogSource --apply
node native/worker-renderer-fog.mjs $fogSource
node native/worker-renderer-fog.mjs $fogSource --apply

Push-Location -LiteralPath $fogSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

For a live comparison, use the new DX11 executable in a disposable game and run the existing `harness/native-save.mjs GAME NEW_WORKER --combat` case with a different fresh worker directory for each mode. The harness sets `ZONEM_WORKER_MODE=1`. Set `ZONEM_WORKER_SOFTWARE=1`, `ZONEM_WORKER_OFFSCREEN=1` and `ZONEM_WORKER_PRECACHE=1` for both runs. Use `ZONEM_WORKER_NO_FOG_VOLUMES=0` for the control and `1` for the candidate. Start both with windowed SDR and volumetric smoke configured on. The closed logs should show `ZM_WORKER_RENDERER_FOG_V1` with `control configured=1` and `disabled configured=1` respectively. `configured=0` means the starting profile already omitted native volumes, so that run does not measure the removal. The marker verifies the option value at R4 startup. Run `harness/worker-offscreen.mjs LOG --require-ready` on each closed log for startup, steady simulation and teardown. Save and cold restore, then repeat on a map with `level.fog_vol` if testing per-map resource removal. Keep native combat and save assertions enabled for both modes.

The focused Node tests applied the complete stack against pinned blobs in a disposable Git fixture and checked the exact edit, byte preservation, line endings, drift and linked-file refusal, and native allocation and load guards. All 10 fog, offscreen, software and precache tests passed. The DX11 build and the [paired native comparison](worker-footprint.md) passed. The option was configured in both profiles and both fresh and restored processes reported the intended state. Per-map fog content and memory savings remain unproven.
