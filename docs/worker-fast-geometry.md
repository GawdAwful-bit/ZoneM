# Offscreen worker without alternate shadow geometry

`ZONEM_WORKER_NO_FAST_GEOMETRY=1` makes the opt-in offscreen WARP worker skip `level.geomx` and the `OGF_FASTPATH` bindings that refer to it. Both static and progressive visuals already render with their normal geometry when that optional mesh is absent. This removes the alternate D3D11 vertex and index uploads, including their temporary upload data. The map's normal buffers, slide windows, sector visuals, collision and skeletal visuals still load. [Offscreen worker](worker-offscreen.md)

## Why this resource boundary

- CoP PvP loads normal and alternate buffers separately. `Fvisual::Render` and `FProgressive::Render` select the alternate mesh only during a shadow-map pass and already use normal geometry when it is absent. Keep that fallback and cut the alternate asset at its loader and binding sites. [CoP level loader](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRenderPC_R4/r4_loader.cpp#L62-L91) · [Static fallback](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRender/FVisual.cpp#L199-L223) · [Progressive fallback](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/Layers/xrRender/FProgressive.cpp#L69-L102)
- xrRazom retains those renderer paths. Its level load establishes CPU `ObjectSpace` before R4 loading and schedules game object updates separately. Its model-pool memory helper also dereferences the fast mesh. Preserve the normal R4 sector graph and protect that diagnostic from an absent fast mesh in the experiment. [xrRazom level load](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/IGame_Level.cpp#L124-L162) · [xrRazom alternate geometry](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRenderPC_R4/r4_loader.cpp#L64-L85) · [Model memory diagnostic](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/Layers/xrRender/ModelPool.cpp#L649-L705)
- In pinned Monolith, only the fast visual binding looks up alternate VB, IB and declaration IDs. Progressive visuals already guard the optional alternate slide windows. Normal visual and sector loading also preserves the resolution of visual IDs during precache. Creature eyes and weapon offsets use native bone transforms, so dropping the skeletal visual would remove a gameplay dependency. Preserve those assets, the R4 targets and the original `Begin` and `End` work while measuring the alternate-buffer cut. [Buffer lookup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRenderPC_R4/r4.cpp#L828-L864) · [Fast visual binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/FVisual.cpp#L72-L105) · [Progressive visuals](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/FProgressive.cpp#L51-L95) · [Monster eye transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L598-L607)

The allocation sizes of these duplicate buffers are map dependent. Global R4 targets and CPU-backed skeletal data remain candidates for a larger reduction. The comparator measures only this experiment's actual map buffer descriptors. Private process bytes, driver overhead, textures, upload peaks and the relative ranking of the other resource families require separate measurements.

## Apply and build

Use a private Monolith checkout pinned at `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. Apply this after offscreen. It composes after fog and touches three pinned source files. The dry-run verifies the pin, offscreen linkage, source contents and anchors. Apply mode stages all edits before replacement. [DX11 toolchain](engine.md#minimum-build-sequence)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$fastGeometrySource = 'E:\ZoneM\.local\monolith-worker-fast-geometry-checkout'
node native/worker-mode.mjs $fastGeometrySource --apply
node native/worker-dx11-probe.mjs $fastGeometrySource --apply
node native/worker-precache.mjs $fastGeometrySource --apply
node native/worker-software.mjs $fastGeometrySource --apply
node native/worker-offscreen.mjs $fastGeometrySource --apply
node native/worker-renderer-fog.mjs $fastGeometrySource --apply
node native/worker-renderer-fast-geometry.mjs $fastGeometrySource
node native/worker-renderer-fast-geometry.mjs $fastGeometrySource --apply
Push-Location -LiteralPath $fastGeometrySource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

In the pinned CI workflow, run `node native/worker-renderer-fast-geometry.mjs engine --apply` only for `matrix.mode == 'worker'`, after the fog experiment and before the build. The unset flag preserves the stock alternate path and emits no fast-geometry report. An explicit `0` measures the control, and `1` measures and omits the alternate buffers. Both require worker mode, WARP and offscreen.

## Live comparison

Use the same DX11 binary and stock map route in two disposable native runs. Set `ZONEM_WORKER_SOFTWARE=1`, `ZONEM_WORKER_OFFSCREEN=1` and `ZONEM_WORKER_PRECACHE=1` for both. Keep the fog flag at the same setting between runs. Set fast geometry to `0` and `1` respectively. Run `node harness/native-save.mjs GAME NEW_WORKER --combat` in each mode with a fresh worker directory and retain individual closed logs before cold restore overwrites them. Run the map-travel case on both modes when checking repeated level loads. The same run should satisfy native combat, persistence and cleanup checks and pass `node harness/worker-offscreen.mjs LOG --require-ready`.

```powershell
node harness/worker-fast-geometry.mjs E:\scratch\control-closed-engine.log E:\scratch\omit-closed-engine.log
```

There is one `ZM_WORKER_FAST_GEOMETRY_V1` line per loaded level in either measured mode. Each line carries the pin, mode, and count/byte pairs for normal VB, normal IB, alternate VB and alternate IB. The native hook reads `D3D_BUFFER_DESC::ByteWidth` from successfully created buffers after loading meshes, sectors and lights. The comparator requires the same ordered number of load markers, matching positive normal buffer footprints, zero candidate fast buffers and a positive control allocation at least once. Compare the same maps in the same order, because the markers contain no map names. A reported byte reduction is a descriptor total, and native save and travel assertions provide separate simulation evidence.

The targeted tests exercise the complete pinned patch stack, exact patch guards and draw fallbacks, read-only preflight, linked and drifted source rejection, and closed log comparison. [The DX11 build passed](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53137532501). Native comparison remains pending.
