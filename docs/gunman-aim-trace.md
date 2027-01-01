# Trace native gunman aim before and after dispersion

The experimental worker can record a stock stalker projectile's input aim, dispersion and actual launch direction. With `ZONEM_WORKER_AIM_TRACE=1`, `CShootingObject::FireBullet` copies the input ray, lets the existing `random_dir` run once, and logs the resulting ray with the original muzzle position, parent and weapon IDs. `CBulletManager::AddBullet` copies the allocated bullet ID under its existing lock before the Lua callback. Logging happens back in `FireBullet` after that lock is released. The ordinary callers use a null trace output, and the runtime trace requires the ZoneM worker gate, a single-player world and a native stalker parent. Damage, hit routing and the Lua callbacks use the usual path.

## Reference comparison

- CoP PvP applies dispersion in `CShootingObject::FireBullet`, adds the bullet to the match manager, and tracks authoritative fired bullets separately from later collision and damage. Capture the two vectors at that boundary and preserve the simulation path. [CoP fire](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ShootingObject.cpp#L439) · [CoP bullet registration](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_Bullet_Manager.cpp#L196)
- xrRazom keeps the native fire/callback path for host rounds. Its mirror can replay shells for presentation, while an independent host RPC relays proxy damage. That makes replayed fire and peer damage separate kinds of evidence. This experiment uses the ZoneM single-player authority and attributes its native projectiles directly. [xrRazom fire](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/ShootingObject.cpp#L489) · [Shell replay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L274) · [Proxy damage relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L485)
- Pinned Monolith creates a projectile ID inside `SBullet::Init`. Its native init callback carries the allocated ID, owner, weapon, start and already-dispersed direction. The stock range observer timestamps that callback with `time_global()`, backed by `Device.dwTimeGlobal`. The native trace reads the same clock immediately before adding the bullet and associates the two vectors via the copied ID. The callback can run Lua while the manager is still active, so the added path keeps a scalar copy and never reads the vector element after the callback. [Monolith dispersion](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponFire.cpp#L38-L49) · [Native ID and callback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_Bullet_Manager.cpp#L255-L301) · [Native clock](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_render_device_script.cpp#L35-L39) · [Range observer](../harness/gunman-range.script#L84)

## Build and collect one lane

On the pinned experimental worker checkout, apply the existing worker stack first. The dry-run checks the Monolith revision, existing worker gate and three exact pinned game sources. `--apply` edits only `ShootingObject.cpp`, `Level_Bullet_Manager.cpp` and `Level_Bullet_Manager.h`.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$aimTraceSource = 'E:\ZoneM\.local\monolith-aim-trace-checkout'
node native/worker-aim-trace.mjs $aimTraceSource
node native/worker-aim-trace.mjs $aimTraceSource --apply
Push-Location -LiteralPath $aimTraceSource
try {
    msbuild.exe src/engine-vs2026.sln /p:Configuration=DX11 /p:Platform=x64 /verbosity:minimal
    if ($LASTEXITCODE) { throw 'DX11 build failed' }
} finally {
    Pop-Location
}
```

The experimental worker build applies `node native/worker-aim-trace.mjs engine --apply` after the renderer patches. For a native run, set `$env:ZONEM_WORKER_AIM_TRACE = '1'` before the existing disposable [gunman range harness](gunman-range.md#controlled-repeats). Keep the same checkpoint, scheduler flags and camera gate for repeats. The harness enables `ZONEM_WORKER_MODE=1`. Keep each closed `range-<distance>-run-<repeat>/appdata/logs/` engine log paired with its trial in `gunman-range.json`. Clear the trace flag after the diagnostic run.

```powershell
node harness/gunman-aim-trace.mjs 'E:\scratch\closed-range-30-run-1.log' 'E:\scratch\gunman-range.json' --range 30 --repeat 1
```

The source logs at most 4,096 native rounds per process and emits an overflow marker if further eligible shots arrive. Records include the engine pin, process ID and per-process sequence. Missing sequences and overflow are surfaced in the report. Use one log per lane and process. The JSON report itself carries no engine process ID, so pairing the right log and trial remains a collection requirement.

## Read the evidence

The comparator uses the original selected-target, distance and camera filters. It joins on the shooter, weapon and projectile IDs and then requires independent clock, muzzle and dispersed-direction agreement. Repeated IDs on either side remain ambiguous even if one occurrence looks closer. An absent record, mismatched clock or ambiguous key stays unresolved. A matching native impact is reported only for the same exact shooter, weapon, projectile and proxy. Routed strikes have no projectile ID and are outside this join.

`before` and `after` project the two directions onto the same target plane using the existing range projection. When the observer captures a native spine sample, the default `0.30` m circular reference helps distinguish these patterns. It is a diagnostic tolerance and can be changed with `--reference-meters`.

| Pattern | Geometric evidence |
| --- | --- |
| `dispersion-moves-away` | Input aim was inside the spine reference and the stock launch ray left it. |
| `offset-before-and-after` | The input aim was already outside the reference and the launch ray stayed outside. Compare the distances to see whether dispersion enlarged the offset. |
| `dispersion-moves-near` | The launch ray entered the reference despite an input offset. |
| `both-near-spine` | Both rays passed near the spine sample. Investigate trajectory, collision or downstream attribution if contacts remain absent. |

Without a spine sample, the two root-relative projections remain available and the pattern is `spine-unavailable`. Rays pointing away or nearly parallel to the plane can be `unprojectable`. The reference is separate from the target's collision shape. Gravity, movement after launch, penetration, ricochets and intervening geometry are outside the projection. A ray pattern can identify where an offset first appeared. It cannot decide whether a bullet should have hit or prove that an unrecorded proxy impact was a miss. The command exits `2` if there are no matched shots and `1` for invalid inputs.

The local archived `gun272` report supplies five eligible 12 m shots and seven eligible 30 m shots. Its 55 m trial supplies none. The archive predates this trace, so the comparator leaves those launch samples unresolved and provides no pre-dispersion diagnosis. The focused tests exercised pinned patch application, callback ordering, stable and ambiguous joins, unmatched clocks and rays, impact attribution, and the existing range harness. Native compilation and trace collection remain pending.
