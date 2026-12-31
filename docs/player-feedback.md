# Player feedback and equipment

## Local health and sound

Anomaly's numeric health bar belongs to the local actor. ZoneM formerly appended the closest other player's HP to a distance label. The proximity line now shows their name, distance, armed state and whether they are down. Target selection still uses the incapacitation signal and line of sight. The TCP test toggles God mode and checks SQLite still records a measured 32% character instead of writing 100%. The [client protection test](playtest-powers.md#real-monolith-check) also exercises ongoing health loss that bypasses the hit callback.

CoP, xrRazom and the pinned Monolith `Actor.cpp` check the local control entity and limping state before playing a looping heavy breath. In stock Anomaly 1.5.3 `creatures/actor.ltx` disables this particular loop. The separate `actor_effects.Update_Breathing` function samples displacement every 180 ms. Its accumulated running time can trigger `play_sound_breath` even with high health and stamina. The client now guards the unmasked callback for the managed local actor. It reads the native settings for injury and stamina from `plugins/actor_effects.ltx`. Wounds, bleeding, low stamina and mask sounds keep their stock paths. The stock sound setting is respected.

The real DX11 probe intercepted the healthy callback on a disposable client. Lua tests separately cover injury, bleeding, depleted stamina, masks and standalone mode. The original incident was observed at high health. Its stamina, bleeding and exact sound source were not recorded. The local `native.txt` condition line now contains current stamina and bleeding for diagnostics. They are omitted from network messages. There is no audio replay of the original incident.

## Rifle visuals

CoP and Monolith use `CWeapon::UpdateAddonsVisibility` on weapon instances. xrRazom passes addon state through `CXrrPeerAvatar::apply_equipped` to a mirrored weapon. ZoneM renders a Monolith script attachment, which skips that weapon initialization. The client samples the owner's three weapon queries. The scene carries bits 1, 2 and 4 for scope, silencer and grenade launcher. The receiver updates the matching optional bones of supported player models and clears stale flags on swaps. Objects still use locally selected assets. No inventory modification comes from a visual flag.

The stock upgrade panel in `ui_inventory.script` uses a configured texture rectangle. It does not show a live render of the current state. The stock artwork is unchanged. The disposable AK-74 had zero installed upgrades, zero equipped add-ons, three optional bones on the remote model, and zero visible optional bones on either rifle. Other weapon variants and optics with separate models still need visual checks.

## Reproduction

Run `node --test test/player-feedback.test.mjs test/renderer.test.mjs test/owner-controls.test.mjs test/admin-items.test.mjs` and the [owner powers test](playtest-powers.md) with `--powers --peers 1`. The live test counts both light items and inspects a synthetic peer's rifle in a real client. It checks the healthy breathing callback directly, without recording system audio.
