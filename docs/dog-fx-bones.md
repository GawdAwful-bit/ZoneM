# Blind dog hit-cycle skeletal verification

The blind dog reports show the renderer playing the stock `critical_hit_torso_0` cycle with visible head movement. The four observed visuals below have that finite impact cycle and `stand_walk_fwd_0`. Their stock motion libraries contain no additive FX tracks. This experiment measures the blind dog cycle used by the current renderer. The [zombie probe](zombie-fx-bones.md) continues to cover the separate directional additive path. [Existing blind dog results](simulation.md#hit-reactions) · [Renderer impact selection](../client/gamedata/scripts/zonem_render.script#L875)

| Model | Previous report | Reported impact length |
| --- | --- | ---: |
| `dog_white` | `1798780673083`, both clients observed the nonlethal reaction and recovery | 667 ms |
| `dog_bulterier_small` | `1798781526048`, both clients recorded the impact and the later death trace passed | 700 ms |
| `dog_black` | `1798781124642`, both clients recorded the impact before the later death check timed out | 700 ms |
| `dog_red_small` | `1798686215272`, both clients recorded the impact and return to walking | 700 ms |

## Private native run

Supply a fresh disposable Anomaly 1.5.3 Windows game directory with stock `fsgame.ltx`, plain `bin/` and `db/`, and the pinned client DX11 executable with visual-only attachments. Leave `gamedata/` and `appdata/` empty or absent. The probe runs one native client and stages a disposable Lua driver. It uses the current attachment playback API without requiring the custom additive hit binding. [Disposable layout validation](../harness/visual-only.mjs#L73) · [Visual-only build](visual-only.md)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/dog-fx-bones.mjs --live --model dog_white --root .local/dog-bones-white-game --output .local/dog-bones-white-result
node harness/dog-fx-bones.mjs --live --model dog_bulterier_small --root .local/dog-bones-small-game --output .local/dog-bones-small-result
```

Use a fresh root and new output directory for each model. The other accepted values are `dog_black` and `dog_red_small`. Read `skeletal-evidence.json` for the outcome and `report.json` for launch and shutdown details. A complete saved trace can be assessed again without launching a game.

```powershell
node harness/dog-fx-bones.mjs --trace .local/dog-bones-white-result/dog-bones-trace.txt
node --test test/dog-fx-bones.test.mjs test/zombie-fx-bones.test.mjs
```

## Evidence required for a pass

1. Both visible, passive copies of the selected model start the same stock walk in one engine callback at half speed. Each copy's native duration must match. At 650 ms the treated copy plays the stock torso impact at full speed, while the control restarts the stock walk. Both calls happen in the same callback, so a cycle restart is present on both arms.
2. The verifier compares the same named bone origins in each copy's pelvis coordinate frame. This removes attachment placement and rigid pelvis rotation or translation from the measurement. Both baselines must match to 4 mm. The untreated walk must advance during baseline, impact, and recovery.
3. The tested bone must move at least 12 mm from the matched control, or more if baseline variation demands it, across at least three consecutive samples spanning 45 ms. The second trial creates fresh bodies and treats the opposite slot. At least one affected bone must recur by name.
4. Both copies restart the walk together after the 650 ms reaction window. The comparison must return within 5 mm after resynchronization. The test checks recovery under that controlled restart. It does not measure natural phase continuity of a live replica.

The trace gate checks the exact model and stock clip names, the expected native impact duration, evidence on both sides of the treatment edge, and continuous sampling. The fixture uses local playback and cannot verify hit delivery, physics response, terrain contacts or on-screen appearance. [Trace parser and adjudication](../harness/dog-fx-bones.mjs)

## Reference decisions

- CoP PvP's dog registers the native forward walk and its base monster resolves a directional hit through the native animation controller. That controller looks for a configured effect on the active animation. The observed Anomaly dog libraries have stock impact cycles, so ZoneM's probe uses the same cycle substitution as the shipped dog renderer and keeps ordinary walk as the control. [CoP dog gait](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/dog/dog.cpp#L125) · [CoP hit signal](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/basemonster/base_monster_feel.cpp#L222) · [CoP FX lookup](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/control_animation_base.cpp#L351)
- xrRazom applies the hit on its host and forwards the confirmed hit to the native mirror. Its peer callback reconstructs local hit direction and supplies the impacted bone. ZoneM renders an attachment on the peer, so this test isolates the local stock cycle that follows the reported impact edge. [xrRazom host application](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L182) · [xrRazom mirror hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L390)
- Pinned Monolith resolves `play_motion` through `ID_Cycle_Safe` and exposes evaluated bone positions through the attachment's world transform. The private motion index verifies both requested tracks and their playback class. The Lua fixture projects evaluated positions into the native pelvis basis before comparing copies. [Pinned dog gait](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ai/monsters/dog/dog.cpp#L137) · [Cycle path](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L1380) · [Bone transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L1664)

Five dog-focused offline tests passed, including verification of all four stock motion indexes, the mocked Lua crossover, and rejection of a rigid body motion with no joint displacement. The January 1 DX11 runs passed for all four listed models. Each model displayed a repeatable change in 30 pelvis-relative bones against the walking control in both treatment orders. Both copies recovered to walking. This isolates the skeletal effect from motion of the attachment itself. It does not establish how clearly that motion reads during a networked encounter.
