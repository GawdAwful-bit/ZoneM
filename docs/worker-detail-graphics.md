# Omit decorative level details on offscreen workers

`ZONEM_WORKER_NO_DETAILS=1` lets the offscreen WARP worker use R4's existing empty-detail state when a map contains `level.details`. That bypasses opening the detail asset, creating its models and slot array, setting up the DX11 instancing pool, and registering the associated visibility task. Simply turning off grass drawing still reaches the asset loader and allocations. The experiment keeps the empty manager allocated, so the normal level unload, device reset and detail reload paths keep their existing object lifecycle.

## Reference path and safety boundary

- CoP's native dedicated `CRenderDevice::on_idle` excludes `Begin`, scene dispatch and `End` through its build guard, while keeping the loading pump, `FrameMove` and the secondary game updates. CPU `ObjectSpace` loads before the renderer and does its own collision initialization. The R4 level loader loads decorative detail models separately. The experiment removes only that renderer asset path and leaves ZoneM's single-player authority on its existing device scheduler. [CoP dedicated device loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L235-L354) · [CoP level collision](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/IGame_Level.cpp#L96-L134) · [CoP R4 details](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderPC_R4/r4_loader.cpp#L64-L96)
- xrRazom still loads detail assets in R4. Detail drawing and its worker task bail when `dtSlots` is empty. Its level load establishes CPU collision before renderer loading and keeps object creation and frame registration separate. Its Device loop retains graphics submission. The ZoneM worker keeps those game steps while reusing the empty detail manager. [xrRazom Device](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/device.cpp#L353-L611) · [xrRazom detail guards](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRender/DetailManager.cpp#L500-L549) · [xrRazom collision and object load](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/IGame_Level.cpp#L124-L162)
- Pinned Monolith already leaves `dtSlots` empty when `level.details` is absent. R4's grass shadows also check for slots before touching detail rendering. The detail task can help prepare hierarchical occlusion, but R4 independently calls `HOM.MT_RENDER()` in its scene path. The transformer leaves level collision, terrain geometry, sector loading, HOM's own scene call, world lights and skeletal visuals in place. It bypasses an existing asset only when the manager has no prior reader, slots, models or DX11 buffers and views. An unexpected populated manager takes the original loader path. [Monolith detail load and unload](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/DetailManager.cpp#L190-L305) · [Grass shadows](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/R_sun.cpp#L330-L356) · [R4 scene occlusion](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderPC_R4/r4_R_render.cpp#L137-L147)

The patch logs the manager's allocated slot bytes, the number of decorative models, and the actual `D3D11_BUFFER_DESC::ByteWidth` and view count of its eight instance buffers. Per-model buffers, textures, shader allocations, CPU lookup caches, driver overhead and process memory are outside those counts. [Native DX11 buffer allocation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderDX10/dx10DetailManager_VS.cpp#L75-L125)

## Isolated integration

Apply on a private Monolith checkout at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` after the existing offscreen worker stack. The transformer checks the pin, source, and offscreen linkage. Its one edit target is `src/Layers/xrRender/DetailManager.cpp`. No apply flag is needed for a dry-run.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$detailGraphicsSource = 'E:\ZoneM\.local\monolith-worker-detail-graphics-checkout'
node harness/worker-detail-graphics-patch.mjs $detailGraphicsSource
node harness/worker-detail-graphics-patch.mjs $detailGraphicsSource --apply
Push-Location -LiteralPath $detailGraphicsSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

In CI, add `node harness/worker-detail-graphics-patch.mjs engine --apply` only to the experimental worker branch, after the current worker transforms and before compilation. The unset flag retains the existing renderer path. `0` records control allocations and `1` attempts the bypass. Both require the offscreen WARP worker.

Use the same compiled DX11 worker, stock graphics settings, and disposable map route for both profiles. Keep `ZONEM_WORKER_SOFTWARE=1`, `ZONEM_WORKER_OFFSCREEN=1`, and `ZONEM_WORKER_PRECACHE=1` in both. Hold the other renderer experiments at the same settings. Run `node harness/native-save.mjs GAME NEW_WORKER --combat` on both profiles and retain each closed fresh and restore log before any restart overwrites it. For repeat-load coverage, compare stock map travel and a device reset separately. Use maps with a stock `level.details` asset to measure the cut.

```powershell
node harness/worker-detail-graphics.mjs E:\scratch\detail-control-fresh.log E:\scratch\detail-skip-fresh.log
node harness/worker-detail-graphics.mjs E:\scratch\detail-control-restore.log E:\scratch\detail-skip-restore.log
```

The comparison requires the same target size and feature level, distinct offscreen process traces, matching detail load order and asset presence, a complete control instance pool, zero measured candidate resources on a skipped load, and at least one actual cut. Both captures must include ready simulation and normal teardown. Native-save assertions provide the separate combat and restore check. The focused source and log tests passed against pinned inputs. All four variants compiled in [run 53158535610](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53158535610). The [footprint driver](worker-footprint.md) pins that executable. All four native processes passed the combat-save or restore checks and exited cleanly. The two controls each loaded 32 models, 12,832,020 slot bytes, eight instance buffers totaling 783,360 bytes and eight views. Each candidate reported zero of these resources on the same level. Both fresh runs first encountered a load with no detail asset. The target remained 1264 × 681. These counts identify the removed resources. Other allocations can also affect the observed process peaks. The device, hidden window and the remaining R4 asset and frame paths are still part of the worker.
