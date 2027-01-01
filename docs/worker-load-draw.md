# Bypass repeated standalone loading draws on offscreen workers

The hidden worker already skips ordinary scene rendering after the level becomes ready. The reduced precache experiment skips intermediate render ticks separately. The live renderer startup trace still reached `CApplication::LoadDraw()`, a standalone frame requested by loading steps and the loading-event pump. Its backend clears the private color view, uploads loading vertices and draws the screen. `ZONEM_WORKER_LOAD_DRAW=1` removes repeated eligible `Begin()` and `End()` calls at this boundary. [Live startup trace](renderer-worker.md#verification) · [Steady scene experiment](renderer-skip.md) · [Precache experiment](worker-precache.md)

## Preserve the native loading path

- CoP PvP calls `LoadDraw()` during load staging and retains a separate device `End()` for precache completion. Its dedicated build uses a broader device compile path. ZoneM keeps the load pump and the common device lifecycle. It cuts the graphical frame only at the existing standalone call boundary. [CoP load draw and stages](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/x_ray.cpp#L1173-L1252) · [CoP precache handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrEngine/device.cpp#L109-L145)
- xrRazom retains the same standalone `Begin → load_draw_internal → End` sequence. Its level loads collision and game objects outside the draw call and pumps peer traffic separately during game frames. The worker leaves those load steps and subsequent simulation frames in their existing sequence. [xrRazom load draw](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/x_ray.cpp#L1605-L1643) · [Level load](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/IGame_Level.cpp#L129-L162) · [Co-op frame pump](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/Level.cpp#L1159)
- Pinned Monolith's `CRenderDevice::End()` consumes precache ticks and performs audio, temporary light and texture cleanup. The new branch has no access to that countdown when it is positive. It retains the `dwFrame` increment and the CPU float mode from `Begin()`. The first successful eligible draw per outer `LoadBegin` and `LoadEnd` pair still uses the stock device path. [Monolith load boundary](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/x_ray.cpp#L1539-L1636) · [Device Begin and End](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/device.cpp#L81-L170) · [D3D loading draw](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/dxApplicationRender.cpp#L64-L89)

A bypass requires an active, ready static R4 offscreen WARP worker, an open load reference, no active draw, no precache ticks, and a completed eligible draw in the same load. Benchmarking, ReShade and queued screenshots keep the affected calls on the stock path. The original load-screen registration, `LoadBegin` shader setup, shader teardown and precache callback still run. Device state polling for an omitted call is deferred to the next stock frame. ShaderBus GPU readbacks also depend on retained backend frames and have no parity claim under the experiment.

## Apply and run the comparison

Use a private checkout at Monolith `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` with the existing worker and offscreen stack already applied. The transformer checks the source pin and the exact worker `x_ray.cpp`, verifies the offscreen hardware seam, and replaces only `src/xrEngine/x_ray.cpp` when run with `--apply`.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$loadDrawSource = 'E:\ZoneM\.local\monolith-worker-load-draw-checkout'
node native/worker-load-draw.mjs $loadDrawSource
node native/worker-load-draw.mjs $loadDrawSource --apply
Push-Location -LiteralPath $loadDrawSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

For CI, apply `node native/worker-load-draw.mjs engine --apply` after the other worker transforms and before compilation in the `worker` matrix branch. For runtime comparison, use the same new executable and disposable stock Game for both runs of `node harness/native-save.mjs GAME NEW_WORKER --combat`. Use fresh worker directories and set `ZONEM_WORKER_SOFTWARE=1`, `ZONEM_WORKER_OFFSCREEN=1` and `ZONEM_WORKER_PRECACHE=1` for each. The harness adds `ZONEM_WORKER_MODE=1`. Set `ZONEM_WORKER_LOAD_DRAW=0` in the control and `1` in the candidate. An unset or unrecognized value selects the existing renderer behavior with no new markers.

Keep the closed fresh and restore logs from each profile. Compare like boots, and pair equivalent loads in the same order. The log gate requires matching offscreen feature level and target dimensions, worker readiness and graceful teardown. Use the native save harness outcome to establish combat, cleanup and cold restore separately. Repeat the comparison with map travel before widening the bypass.

```powershell
node harness/worker-load-draw.mjs E:\scratch\control-fresh.log E:\scratch\skip-fresh.log
node harness/worker-load-draw.mjs E:\scratch\control-restore.log E:\scratch\skip-restore.log
```

Each `ZM_WORKER_LOAD_DRAW_V1` record closes one outer load. It reports the process, mode, load ordinal, draw calls, completed submissions, declined `Begin` calls, omitted attempts, completed eligible submissions, and calls protected by an active precache countdown. The comparator requires a completed eligible candidate frame and a matching control load with repeated real submissions. `bypassedDeviceAttempts` measures avoided `Begin` calls. The actual number of would-have-completed candidate frames can differ from control because load timing can differ. The diagnostic counts these call boundaries and leaves GPU activity, shader warmup, and CPU or memory savings to native measurement.

The tests exercise the complete pinned source transform, the first-draw and precache guards, preservation of load bookkeeping, and the offline comparison. WARP device creation, the hidden window, loading resources, ordinary precache draws and model uploads remain dependencies. [Windows build 53154018543](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53154018543) compiled the pinned executable. The [loading comparison](worker-footprint.md) checks fresh and restored boots separately. Both profiles completed both boots, restored the corpse and exited normally. On both fresh and restored starts the first load recorded 29 calls. The control submitted all 29. The candidate submitted one eligible frame and two protected frames, skipping 26 calls. Both fresh starts also submitted all 28 protected frames of the second load. The WARP device was still present in all four processes. The [observed memory peaks](worker-footprint.md) give no consistent saving, so the behavior stays opt-in.
