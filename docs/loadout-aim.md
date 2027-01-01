# Paired native PM aim and stow

The opt-in sidecar uses Alpha's existing stock `wpn_pm` in weapon slot 2 or 3. Start with both disposable Cordon clients online and mutually visible, Alpha standing, and any active weapon lowered. The test chooses stationary crouch-aim for the locomotion variation. It neither creates inventory objects nor changes the ammunition, bindings, aim-toggle setting, or server state. The pair should run without simultaneous combat, inventory, movement, or ownership trials.

## Run the private pair

The paired runner accepts `--loadout-aim` alone on a disposable native Cordon pair. It stages the sidecar before each launcher starts. Both game directories need their normal client scripts installed first. The runner restores the original weapon selection and stance and removes its sidecars after shutdown.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/playtest.mjs --alpha PATH_TO_DISPOSABLE_ALPHA --bravo PATH_TO_DISPOSABLE_BRAVO --server PATH_TO_FRESH_SERVER --native --worker PATH_TO_STOPPED_CORDON_WORKER --loadout-aim
```

## Pass criteria

| Phase | Alpha's native state | Bravo's independently observed replica |
| --- | --- | --- |
| Draw | Same PM drawn, standing, `IsZoomed()` false | Visible stock PM attached to the right finger, `norm_torso_1_idle_0` |
| Aim | Bound zoom press, `IsZoomed()` true | Same visible mesh and grip, `norm_torso_1_aim_0`, distinct hand or gun transform |
| Lower | Bound zoom release or a stock toggle press, `IsZoomed()` false, PM still drawn | Lowered idle clip returns and the measured pose approaches the initial draw |
| Crouch aim | Bound crouch press and hold, native `mcCrouch` and `IsZoomed()` true | Crouch flag and `cr_torso_1_aim_0`, with the rendered skeleton lower by at least 10 cm |
| Stow | Stock inactive slot, active item absent, source PM still in its original slot | Same visible peer body with the PM child removed |

Every phase also needs new native inventory, scene and movement snapshots. The sidecar reads the actual model path, finger anchor, body-space hand and gun transforms, and head-to-foot height from Bravo's existing attachments. After a short settling window, it keeps at least three advancing samples in each phase. It requires at least two samples that differ from the previous pose by 25 mm in hand or gun position or 5° in gun orientation. A hidden gun cannot satisfy the stow gate. Alpha's PM ID and magazine count must stay constant. [Probe](../harness/loadout-aim.mjs) · [Lua inputs and attachment readback](../harness/loadout-aim.script)

Cleanup releases the probe's own zoom and crouch inputs, clears a latched toggle when needed, and restores the original native slot on the same actor. Both sidecars must acknowledge cleanup while their disposable sessions are available. If a client exits or disconnects before that acknowledgement, discard its disposable state. The probe records this as a failed cleanup.

## Reference decisions

- RayLink captures the owner's actual current leg, torso and head MotionIDs with the active inventory slot. Its host maps the authenticated sender to the avatar and relays those motions. The peer validates each MotionID before applying it to the current skeleton. RayLink-Coop's avatar pose test checks that native weapon idle selects the zoom torso only when `IsZoomed()` is true. ZoneM's separate attachment renderer needs both the native aim observation and the resulting physical replica pose, so the timeout now records those boundaries independently. [RayLink owner capture and host relay](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrGame/coop/coop_players.cpp#L124) · [RayLink avatar playback](https://github.com/stormie-labs/RayLink-Engine/blob/6901ffec08e008dfd36745486b08f8adc9dee74f/src/xrGame/coop/coop_players.cpp#L414) · [RayLink-Coop pose test](https://github.com/stormie-labs/RayLink-Coop/blob/06a71fd017e2369935f946f9f1a5408d5c2a180b/tests/test_avatar_pose.cpp#L55)
- CoP PvP processes zoom through `CWeapon::Action` and exports `IsZoomed()` with native weapon state. The remote weapon uses the imported zoom bit. The probe exercises the stock input edge and checks the native readback before accepting any visual evidence. [CoP zoom input](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L951) · [CoP weapon replication](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L575)
- xrRazom samples native `IsZoomed()` into its player state, checks sender ownership on the host, and applies zoom and slot state to the receiving native avatar. ZoneM has a separate renderer attachment, so Bravo's checks use actual mesh and skeleton data alongside the scene aim bit. [xrRazom zoom sampling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_player_sync.cpp#L180) · [xrRazom host ownership](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L207) · [xrRazom avatar application](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L195)
- Pinned Monolith exposes the in-engine press, release, hold, inventory-slot and weapon zoom APIs used here. ZoneM reports native inventory aim through the bridge and scene, then picks a standing lowered, standing aimed, or crouched aim cycle for the held PM. The private stock `stalker_animation.omf` contains all three selected clips. [Monolith keyboard entry points](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L1301) · [Monolith zoom behavior](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L1651) · [Native inventory report](../client/gamedata/scripts/zonem.script#L2071) · [Scene aim](../src/scene.mjs#L62) · [Renderer cycle selection](../client/gamedata/scripts/zonem_render.script#L126)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test test/loadout-aim.test.mjs test/renderer.test.mjs
```

## First live timeout

Run `1798821952365` passed the draw stage and timed out waiting for aim. The terminal report still showed one welcome per client and the stock PM with eight loaded rounds. Its final inventory and scene snapshots show aim off. The driver lowers the weapon during cleanup before the pair saves those snapshots, so the report cannot establish which aim boundary failed.

One stock input race is possible. Monolith's `switch2_Showing` marks the weapon pending and starts its draw motion. `OnAnimationEnd(eShowing)` switches it back to idle. The `kWPN_ZOOM` handler requires `!IsPending()` before zooming in, and the probe sends one press on the aim stage. The draw gate observes weapon selection and the third-person mesh, so it does not establish that the first-person draw is finished. [Monolith draw transition](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponMagazined.cpp#L1197) · [Draw completion](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponMagazined.cpp#L1007) · [Pending guard on zoom](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L1651)

Rerun the same private pair. On a timeout, `report.json` now retains the last pre-cleanup observations in the error string. `observed` lists the gates that matched at least once. `last.pending` lists the gates that were still unmatched at the final poll.

- If native aim never becomes true, add the native PM's `IsPending()` readback to the input sidecar. Hold the aim command until the same active PM returns false, then issue one bound zoom press and verify `IsZoomed()`. The stock weapon binding already exposes both methods. If the ready weapon still does not zoom, record its bound DIK and the stock input callback result. [Pending binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponAK74.cpp#L277)
- If native aim becomes true but the bridge or scene gate never matches, inspect the emitted inventory aim bit and the server's reload suppression in that order. When those match, use the recorded mesh kind, clip, grip and stance to isolate the observer gate. [Bridge decoder](../client/bridge.mjs#L43) · [Scene aim](../src/scene.mjs#L62)

All 43 focused offline tests passed. They cover the paired driver, mocked native hold and toggle bindings, stock model and hand checks, rejection of clip-only telemetry, and pre-cleanup evidence for both an input failure and a scene propagation failure. Live weapon aim, scoped optics, and aiming during translation remain unverified by this sidecar.

A subsequent paired Monolith run passed all 74 checks, including standing and crouched PM aim, lowering and stowing, tracked skeleton and weapon presentation, cleanup and rejoining after restart. The added diagnostics did not change weapon input. The original intermittent timeout remains unexplained.
