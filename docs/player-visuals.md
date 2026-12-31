# Remote player weapon visuals

The third-person renderer uses the existing `equip(id, section, attack, aim, now, reload)` call. It resolves the weapon section through the local game configuration and checks that its stock world model exists before attaching it to the animated right hand. Aim selects the stock standing or crouched cycle for the current gait. The renderer uses the latest aim and gait when a reload finishes.

| Stock animation slot | Examples | Reload animation |
| --- | --- | --- |
| 1 | PM, Fort-12 | Single cycle |
| 2 | AK-74, FAL, G3, G3SG1, SCAR, SVD, Saiga-12S | Single cycle |
| 3 | BM16, TOZ-34 | Single cycle |
| 9 | MP-153, SPAS-12, Remington 870 | Open, load, close |
| 10 | Protecta | Open, load, close |

The examples were checked against the Anomaly 1.5.3 weapon INIs and their world OGF entries in `meshes_dynamics.db0`. The weapon slots use the stock `norm_torso_<slot>_*` and `cr_torso_<slot>_*` animation families from `actors/stalker_animation.omf`. Other locally installed weapon sections can render if their slot, world path, hand dependence, and attachment offsets pass the same checks.

Slots 1–3 start `reload_0` once when the reload flag turns on. Slots 9 and 10 start `reload_0`, play the looping `reload_1` while the flag stays on, and play `reload_2` when it turns off. Switching weapons or going down interrupts the sequence. The reload flag gives the renderer no shell count or reload substate. The loading loop is a third-person animation estimate, and the attached model follows the hand as a unit. Moving parts, separate magazine or shell meshes, optic alignment, and exact first-person timing are outside this coverage.

For a disposable two-client check, equip a FAL and then an MP-153 on one client. From the observer, verify the model tracks the right hand and the animation returns to the current aim and stance after reloading. In a test session, `animations.txt` includes the active clip and the `reload` phase. `node --test test/renderer.test.mjs` exercises the renderer with mocked Monolith attachments.

## Remote player outfits

From each accepted authoritative peer row, call `zonem_render.outfit(peer.id, peer.outfit)` alongside the existing `equip` and `wounded` calls. Pass the stock section name, or `nil` or `'-'` when the peer has no outfit. Unsupported sections also use the existing replica appearance. The call reports whether the requested section has a verified local model. The body applies the latest request during the regular pose update, including on first sight of a peer. `zonem_render.inspect_outfits()` returns rows with peer ID, requested supported section or `-`, and the active body model path.

| Supported stock sections | Stock outfit definition | World model under `actors/stalker_neutral` |
| --- | --- | --- |
| `novice_outfit`, `novice_outfit_camo`, `novice_outfit_tourist` | `o_novice.ltx` | `stalker_neutral_1.ogf` |
| `stalker_outfit` | `o_sunrise.ltx` | `stalker_neutral_2.ogf` |
| `nbc_outfit` | `o_nbc.ltx` | `stalker_neutral_2_gp5.ogf` |

The allowlist uses the `actor_visual` records in stock Anomaly 1.5.3. These models share the replica's 47-bone hierarchy and stock stalker movement, combat, and wounded motion sets. The renderer checks the local world mesh before use. The body changes under the existing root, preserving its interpolated position and yaw. The held weapon is recreated on the new body's right-hand bones, and an already wounded replica stays in the grounded idle with its torso available for aid targeting. Active shot, reload, and wound transitions finish before the body changes. Appearance coverage is limited to the listed outfits and their included mesh details. Separate helmets, backpacks, and other outfit sections use their existing behavior.

The player bridge now reads the equipped slot 7 section and sends the section name with the scene. The server passes through only recognized section names when the outfit flag is present. The receiving client resolves the mesh locally. This is cosmetic evidence of the reported slot. It cannot grant an item or alter armor protection.
