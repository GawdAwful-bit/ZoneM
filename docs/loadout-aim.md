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

- CoP PvP processes zoom through `CWeapon::Action` and exports `IsZoomed()` with native weapon state. The remote weapon uses the imported zoom bit. The probe exercises the stock input edge and checks the native readback before accepting any visual evidence. [CoP zoom input](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L951) · [CoP weapon replication](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L575)
- xrRazom samples native `IsZoomed()` into its player state, checks sender ownership on the host, and applies zoom and slot state to the receiving native avatar. ZoneM has a separate renderer attachment, so Bravo's checks use actual mesh and skeleton data alongside the scene aim bit. [xrRazom zoom sampling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_player_sync.cpp#L180) · [xrRazom host ownership](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L207) · [xrRazom avatar application](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L195)
- Pinned Monolith exposes the in-engine press, release, hold, inventory-slot and weapon zoom APIs used here. ZoneM reports native inventory aim through the bridge and scene, then picks a standing lowered, standing aimed, or crouched aim cycle for the held PM. The private stock `stalker_animation.omf` contains all three selected clips. [Monolith keyboard entry points](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L1301) · [Monolith zoom behavior](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L1651) · [Native inventory report](../client/gamedata/scripts/zonem.script#L2071) · [Scene aim](../src/scene.mjs#L62) · [Renderer cycle selection](../client/gamedata/scripts/zonem_render.script#L126)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test test/loadout-aim.test.mjs test/renderer.test.mjs
```

All 41 focused offline tests passed. They cover the paired driver, mocked native hold and toggle bindings, stock model and hand checks, and rejection of clip-only telemetry. Live weapon aim, scoped optics, and aiming during translation remain unverified by this sidecar.
