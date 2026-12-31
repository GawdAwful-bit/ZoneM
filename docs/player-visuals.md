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
