# Experimental worker sight and shot trace

This opt-in source patch follows the 30 m [gunman range result](gunman-range.md#controlled-pre-dispersion-trace). It records the stock sight input, the exact saved positions used for prediction, the ray returned by the gunman, and the ray that reaches bullet initialization. It also observes the existing scripted pose setter for an explicitly identified proxy. All records come from the experimental single-player worker.

## Apply and enable

Use a private checkout at Monolith `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. After applying the existing worker stack, including `harness/worker-detail-graphics-patch.mjs` and `native/worker-aim-trace.mjs`, run the sight preflight and apply it before building that checkout. Preflight verifies the pinned worker gate, the exact normalized aim-trace and detail-patch outputs, and each original source to be edited. Application stages the five edits and one new private header, and rolls back source replacements on failure. The game build configuration and CI need no file edits to include the header.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node native/worker-sight-trace.mjs E:\ZoneM\.local\private-engine
node native/worker-sight-trace.mjs E:\ZoneM\.local\private-engine --apply
```

When the rebuilt experimental worker is ready, set the following before launching the existing disposable gunman-range fixture. `startWorker` supplies `ZONEM_WORKER_MODE=1` and inherits the trace settings. The example gunman is the saved NPC in the controlled trial. Use the engine ID from the actual checkpoint.

```powershell
$env:ZONEM_WORKER_SIGHT_TRACE='1'
$env:ZONEM_WORKER_SIGHT_SHOOTER='25006'
$env:ZONEM_WORKER_AIM_TRACE='1'
```

The new trace requires `ZONEM_WORKER_SIGHT_TRACE=1` and a decimal shooter ID from `1` to `65534`. Set `ZONEM_WORKER_SIGHT_TARGET` to an independently confirmed proxy engine ID to restrict sight rows and enable pose rows. Leave it unset if the proxy's new ID is assigned during startup, then select the proxy ID when reading sight rows. Shot rows still include the nominated gunman's current selected enemy when a target filter is set. `ZONEM_WORKER_AIM_TRACE=1` enables the companion dispersion trace. The new trace can obtain a native bullet ID on its own if the older runtime trace is disabled or reaches its cap.

Each process can emit up to 4,096 `sight` rows, 1,024 `shot` rows and 1,024 `pose` rows. The first additional event in a stream emits one `limit` row. A busy worker can reach a cap before the scoring window ends. Preserve the limit marker and retain the full closed logs from each worker as separate files.

## Reading the native records

Search the closed log for `ZM_WORKER_SIGHT_TRACE_V1 <pin>`. Fields after the record type are whitespace-delimited. Each vector is three world-space components. The engine clock is `Device.dwTimeGlobal` in milliseconds and the frame is `Device.dwFrame`. Each event stream has its own sequence counter. Object IDs are local to the worker process. `65535` means no selected enemy. Head yaw and pitch are engine values in radians using the engine's signs.

| Type | Fields following the type |
| --- | --- |
| `sight` | PID, sequence, engine ms, frame, shooter, target, numeric sight action, fire-object state, present in feel-vision list, exact-point request, history count examined, older position ms, newer position ms, prediction horizon seconds, base aim point, resulting aim point, target root, older position, newer position, eye origin, current yaw, current pitch, target yaw, target pitch |
| `shot` | PID, sequence, engine ms, frame, shooter, weapon, bullet ID, used burst-start ray, shot number, fire-parameter ms, fire-parameter frame, fire-parameter branch, selected enemy, returned fire origin, returned fire direction, actual bullet origin, actual pre-dispersion ray, eye origin, eye direction, current yaw, current pitch, target yaw, target pitch |
| `pose` | PID, sequence, engine ms, frame, target, root before the existing setter, requested root, root immediately after the transform |
| `limit` | PID, stream name, stream cap |

For `sight`, a horizon of `-1` means the lead branch did not run. A fallback row outside the feel-vision list records the native base point and the early return. The current and target head values in that row are readbacks of the existing state. On the visible path the hook copies the same `SavedPosition` pair used by stock code, including the older distinct-time candidate found by the backward scan. With fewer than two examined entries both stored sample fields are zero. The base and result provide the actual delta even with a zero prediction horizon.

For `shot`, the return branch includes standing eye, moving head, crouched eye, animation, sniper and fallback cases. `unobserved` means the call did not return through the instrumented stalker branch, and the fire-parameter and head fields are zero. Always use the actual bullet origin and ray for projection. The returned fire origin and direction describe the current `g_fireParams` call. A cached burst-start ray can differ. The scope binds a `FireTrace` call to its actual synchronous `FireBullet` calls. Join exact shots to `ZM_WORKER_AIM_TRACE_V1` on PID, engine ms, shooter, weapon and bullet ID, then reuse the existing comparison to match the proxy root, spine and collision IDs. Join sight and pose rows by worker, object IDs, engine frame and time. Several sight evaluations can precede one shot, so that association does not carry a shared bullet ID.

Use the 30 m matched shots to compare the horizontal base-to-result change against the rightward pre-dispersion offset. A visible-path history step and same-direction predicted displacement would support the lead hypothesis. If the result is centered while the fired ray is offset, compare the target head angles, current eye and returned direction. The optional pose row covers the scripted transform at the point it executes. Native movement between setter calls, connector revisions and collision geometry are outside that row. The existing Lua launch evidence still provides the root and spine at bullet initialization.

## Reference paths and checks

- CoP PvP already uses `CSightAction::predict_object_position` and passes `g_fireParams` through `CWeaponMagazined::state_Fire`, including the stored burst-start path. The patch observes those same divisions in Monolith. [CoP sight history](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/sight_action.cpp#L317) · [CoP weapon loop](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponMagazined.cpp#L497)
- xrRazom retains the native sight action and uses `CXrrPeerAvatar::apply_player_state` to feed interpolated peer position and orientation. Its broadcast path can read a host aim ray for transmission. ZoneM's worker instead sees the stock NPC proxy set by `zonem_targets.script`. The trace records that proxy's native pose and aim history. [xrRazom avatar state](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L136) · [xrRazom native sight action](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/sight_action.cpp#L379) · [ZoneM proxy setter](../dedicated/zonem_targets.script)
- Monolith `CSightAction::predict_object_position` supplies the prediction inputs, `CAI_Stalker::g_fireParams` chooses the ray, and `CWeaponMagazined::state_Fire` chooses whether to reuse a burst-start direction. The existing aim trace supplies the ID from `AddBullet` before the Lua initialization callback. The sight patch reuses that ID handoff and the exact stock `FireTrace` and dispersion calls. [Monolith aim history](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/sight_action.cpp#L379) · [Monolith fire parameters](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ai/stalker/ai_stalker_fire.cpp#L145) · [Existing aim trace](../native/worker-aim-trace.mjs)

```powershell
node --test test/worker-sight-trace.test.mjs test/gunman-aim-trace.test.mjs
```

The isolated tests apply the source patches on a disposable fixture assembled from the pinned Git objects. They verify prerequisite refusal, source drift, hard-link refusal, dry-run behavior, CRLF preservation, stream and field bounds, and preservation of the existing aim marker and stock call sites. They do not compile C++ or start a game. The [Windows worker job](https://github.com/GawdAwful-bit/ZoneM/actions/runs/53160774675) compiled the instrumented binary. The extracted DX11 executable measured SHA-256 `3F6F916D2836FE041BF9DC0781DC9649AB57A0F402C1A353625FD6841F22A3EE`. Native prediction measurements remain open. Keep the generated checkout, private traces and game assets out of git.
