# Zombie hit FX skeletal verification

The Cordon playtest report from run `1798815860473` recorded a nonlethal right-side hit on `zombie_weak`, with visual `monsters\zombie\zombie_2`. Both client receipts under `combat.shots[0].evidence.receipts` identified impact serial 1 and the same right-side model. The combined playtest timed out waiting for the remaining melee and motion conditions. The new probe isolates the question left open by the receipts and measures whether the native blend changes the stock model's bone transforms. [Previous live gate](creature-hit-fx-live.md)

## Native invocation

Use a fresh disposable Windows Anomaly 1.5.3 game directory with plain `bin/`, `db/` and stock `fsgame.ltx`. Leave `appdata/` and `gamedata/` empty or absent. Supply the pinned DX11 executable with the visual-only attachment, render transform and creature hit-FX changes. No dedicated server, worker, second game, checkpoint, or network session is needed. Keep the launcher and game input unattended during the probe. [Pinned build procedure](attachment-hit-fx.md) · [Disposable layout validation](../harness/visual-only.mjs#L73)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/zombie-fx-bones.mjs --live --root .local/zombie-fx-bones-game --output .local/zombie-fx-bones-result
```

Use a new output directory. Read its `skeletal-evidence.json` for the skeletal gate and `report.json` for the game runner lifecycle. The complete trace is retained as `zombie-bones-trace.txt` and can be rerun without starting a game.

```powershell
node harness/zombie-fx-bones.mjs --trace .local/zombie-fx-bones-result/zombie-bones-trace.txt
node --test test/zombie-fx-bones.test.mjs
```

## Comparison

1. The client positions its camera in the same clear Cordon lane used by the native peer-walk harness. It creates two visible, passive zombie bodies on separate visual-only bolt carriers and starts the same stock base cycle on both in one engine callback. The next trial uses fresh instances and puts the hit on the opposite slot.
2. The stock `zombi_animation.omf` has a 119-sample `stand_walk_fwd_0` cycle flagged stop-at-end and a ten-sample additive `fx_stand_r` track. Both copies play the base cycle at 0.4 speed so it spans the complete observation. The probe requires the same finite native cycle duration for both copies and both trials. At about 650 ms, it calls the actual `play_creature_hit_fx('right')` binding once on the chosen copy.
3. Each sample contains both bodies' visible bone origins and two orientation axes, expressed in each attachment's own coordinate system. This removes the different positions of the carriers from the comparison. The control must show continuing base motion. The two bodies must match before the hit and again after the FX has settled, within 3 mm and 0.75° before impact and 4 mm and 1° in the tail.
4. The same named bone must exceed the baseline-adjusted threshold in both trials. The minimum thresholds are 6 mm of displacement or 2° of angular difference. Evidence requires at least three consecutive samples spanning 45 ms. The verifier rejects malformed, incomplete or discontinuous captures, isolated spikes, and a blend receipt with no measured movement.

The result applies to the reported zombie visual, right side and matched walk cycle on this attachment path. Directional variation, other models and the full multiplayer melee trial remain separate, as does the final onscreen visibility of the motion. [Native peer-walk lane](remote-peer-walk.md) · [Trace adjudicator](../harness/zombie-fx-bones.mjs)

## Reference decisions

- CoP PvP queues a hit for match-server handling and dispatches it to the destination client. For native creatures `CBaseMonster::HitSignal` selects the side, then `CControlAnimationBase::FX_Play` selects a directional effect from the current animation. This probe measures that type of directional effect layered on top of the same ordinary cycle on both bodies. [Match hit](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757) · [Native hit signal](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/basemonster/base_monster_feel.cpp#L222) · [Directional FX selection](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/control_animation_base.cpp#L351)
- xrRazom applies `target->Hit` on the host and echoes applied hits. The mirror callback transforms the hit direction to victim space and forwards the hit bone and direction. ZoneM already has dual client receipt evidence for that part of the chain. The isolated probe uses one local renderer to hold both attachments to the same engine clock. [Host apply and echo](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L182) · [Mirror callback](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L390)
- Pinned Monolith's `PlayFX` sets up a blend over native bone tracks, and `bone_transform` composes the attachment transform with the evaluated skeleton transform. The probe reads that evaluated transform and removes the attachment transform before comparing it. ZoneM's binding selects `fx_stand_r` for the exact zombie model and returns whether `PlayFX_Safe` allocated the blend. The measured transforms provide independent evidence after that allocation. [Native FX blend](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/SkeletonAnimated.cpp#L547) · [Bone transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L1664) · [ZoneM binding](../native/attachment-hit-fx.mjs#L56)

Five focused tests passed, including checks against the private stock `zombie_2` motion index and a Lua driver test with mocked engine bindings. The January 1 native DX11 comparison passed both treatment orders. On `stand_walk_fwd_0`, the right-side effect displaced or rotated 32 of the same bones in both trials. The head differed from the matched control by about 8 cm and 21.81° to 22.02°. Spine rotation at `bip01_spine1` reached 12.41° and 12.54°. This proves a skeletal response for the tested effect and walk cycle in isolation. The earlier paired test independently verified delivery of the event. Neither test proves that this zombie made a melee attack.
