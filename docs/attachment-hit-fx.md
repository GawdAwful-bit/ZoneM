# Experimental creature attachment hit FX

Use a disposable Monolith checkout pinned to `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. Apply these transforms in order. Omitting `--apply` from the third command checks the sources without writing them.

```powershell
node native/visual-only.mjs PATH_TO_DISPOSABLE_MONOLITH --apply
node native/attachment-transforms.mjs PATH_TO_DISPOSABLE_MONOLITH --apply
node native/attachment-hit-fx.mjs PATH_TO_DISPOSABLE_MONOLITH --apply
```

The new method is `body:play_creature_hit_fx(side) -> boolean` on the visual-only body attachment. `side` is exactly `"front"`, `"back"`, `"left"` or `"right"`. The method selects the fixed stock clip name from the attachment's exact extension-free model path and the side. The manifest in `native/attachment-hit-fx.mjs` contains 43 audited models in 10 families. It uses `stand_fx_*` for borya, fracture, rotan, snork and tushkano, and `fx_stand_*` for poltergeist, pseudodog, up_monsters, zombi and zombie. The method returns false for unlisted models, physics-backed attachments, invalid sides, missing FX, models without animated kinematics and a full blend pool. `PlayFX_Safe` plays a native additive blend at stock strength with its own native expiry. This method leaves the running cycle and its completion state alone. [Audited stock motion parameters](creature-clip-coverage.md) · [Pinned additive blend](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/Layers/xrRender/SkeletonAnimated.cpp#L547-L584)

## Renderer integration boundary

The renderer can use this optional call once per fresh, nonlethal impact edge that carries a verified side for that same native lifetime. If the function is absent or returns false, keep the existing supported hit cycle or continue the creature's current locomotion. A successful additive blend needs no hit-cycle recovery timer.

```lua
local function try_creature_hit_fx(body, side)
    if side ~= 'front' and side ~= 'back' and side ~= 'left' and side ~= 'right' then return false end
    local ok, played = pcall(function()
        local play = body and body.play_creature_hit_fx
        return type(play) == 'function' and play(body, side) == true
    end)
    return ok and played == true
end
```

Direction exists at the stock host callback boundary. Pinned `CEntity::Hit` transforms the incoming shot direction to victim space and inverts it before `HitSignal`, which only receives a hit with a valid bone. `CBaseMonster::HitSignal` requires the creature to be alive, determines a side from local heading and forwards that direction and bone through the native callback. Anomaly's extracted `bind_monster.script:262` forwards `monster_on_hit_callback(obj, amount, local_direction, who, bone_index)`. ZoneM's current `worker_wounded(npc, amount)` drops the direction and bone. Its population serial and client mailbox carry only the count. The separate player strike path is evidence for hits on players and cannot supply a creature's side. [Pinned hit transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Entity.cpp#L112-L129) · [Pinned monster signal](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ai/monsters/basemonster/base_monster_feel.cpp#L247-L280) · [ZoneM population host](../dedicated/zonem_host.script) · [ZoneM scene bridge](../client/bridge.mjs)

The next integration should capture the stock callback direction for the living native creature and bind a validated cardinal side to that exact impact serial. Use the same victim-local heading as `HitSignal` and its left, back and right intervals at 45–135°, 135–225° and 225–315°, in that order, with front for the rest. Leave the side absent for missing or invalid hit evidence. Carry the optional enum and its serial through the population parser, scene and Lua mailbox. A coalesced update can report the side of its newest impact only. The first visible serial establishes a baseline, and stale, lethal or duplicate observations should not start a blend. The chosen first-pass clip families use shared stock directional effects. Exact selection from the host's current animation would need the native active-motion state too.

## Reference decisions and verification

- Original CoP queues `GE_HIT` as `GAME_EVENT_ON_HIT`. The match server calls `OnHit` and broadcasts the hit, which the client dispatches to the destination game object. In the native creature path, `CBaseMonster::HitSignal` and `CControlAnimationBase::FX_Play` select a directional effect from the current motion and play it additively. The attachment method uses the additive path and leaves direction derivation to the host. [CoP match hit](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757-L774) · [CoP event dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level.cpp#L417-L429) · [CoP hit signal](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/basemonster/base_monster_feel.cpp#L222-L243) · [CoP FX selection](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ai/monsters/control_animation_base.cpp#L351-L369)
- xrRazom applies the native hit on the host and echoes confirmed damage. The peer hit echo reconstructs victim-local direction and forwards the hit callback with bone evidence on its native mirror. ZoneM keeps render attachments and requires an explicit host direction field for the optional method. [xrRazom hit signal](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/ai/monsters/basemonster/base_monster_feel.cpp#L245-L279) · [xrRazom host and peer hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L182-L209) · [xrRazom hit echo](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L366-L409)

Run `node --test test/attachment-hit-fx.test.mjs test/creature-clip-coverage.test.mjs`. All eight tests passed with the pinned source fixture, private stock motion indexes and Lua fallback cases. The experimental visual build includes the transform after the attachment transform patch. The renderer needs a verified host side before using it. Compilation and real client rendering still require a separate opt-in verification.
