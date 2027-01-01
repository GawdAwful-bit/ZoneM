# Remote player weapon visuals

The third-person renderer uses `equip(id, section, attack, aim, now, reload)`. For remote players it accepts the stock sections below and the [verified AK-74 variants](renderer-loadout.md). Each section maps to a fixed world model, grip offset, and animation slot. The renderer checks the local mesh before attaching it to the animated right hand. Unknown sections and missing models show the avatar unarmed. Aim selects the stock standing or crouched cycle for the current gait. The renderer uses the latest aim and gait when a reload finishes.

| Stock animation slot | Allowed sections | Reload animation |
| --- | --- | --- |
| 1 | `wpn_pm`, `wpn_pm_actor`, `wpn_pb`, `wpn_fort`, `wpn_beretta`, `wpn_colt1911` | Single cycle |
| 2 | `wpn_ak74`, `wpn_fal`, `wpn_g3`, `wpn_g3sg1`, `wpn_scar`, `wpn_svd`, `wpn_saiga12s`, `wpn_l85`, `wpn_l85_alt`, `wpn_l85_custom`, `wpn_l85_modern` | Single cycle |
| 3 | `wpn_bm16`, `wpn_bm16_full`, `wpn_toz34` | Single cycle |
| 8 | `wpn_ak74u`, `wpn_bizon`, `wpn_mp5`, `wpn_mp7`, `wpn_p90`, `wpn_ump45`, `wpn_vityaz` | Single cycle |
| 9 | `wpn_mp133`, `wpn_mp153`, `wpn_spas12`, `wpn_remington870` | Open, load, close |
| 10 | `wpn_protecta`, `wpn_protecta_camo` | Open, load, close |

The mappings come from `visual`, `position`, `orientation`, `hand_dependence`, and `animation_slot` in the Anomaly 1.5.3 `configs/items/weapons` INIs. World OGF paths were checked against `meshes_dynamics.db0`. Slots 3, 8, 9, and 10 have verified standing and crouched aim, attack, and reload clips in `actors/stalker_animation.omf`. NPC replicas retain their separate host-fed equipment lookup.

Slots 1–3 and 8 start `reload_0` once when the reload flag turns on. Slots 9 and 10 start `reload_0`, play the looping `reload_1` while the flag stays on, and play `reload_2` when it turns off. Switching weapons or going down interrupts the sequence. The reload flag gives the renderer no shell count or reload substate. The loading loop is a third-person animation estimate, and the attached model follows the hand as a unit. Moving parts, separate magazine or shell meshes, optic alignment, and exact first-person timing are outside this coverage.

### Reference decisions and integration limits

- **Original X-Ray PvP and pinned Monolith.** Actor export/import carries the active inventory slot, `GE_WPN_STATE_CHANGE` feeds the native weapon state, and `CWeapon::UpdateXForm` uses the owner's weapon bones. ZoneM keeps the existing right-hand attachment transform and selects stock torso cycles on arm, fire, and reload changes. Its remote attachment has no native inventory item to activate. [PvP actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp) · [PvP weapon](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp) · [Monolith weapon](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp)
- **xrRazom.** The host checks the sender of `PLAYER_EQUIPPED` and relays active slot, weapon section, and item data. `CXrrPeerAvatar::apply_equipped` calls `ensure_weapon` for the mirrored item. `WPN_STATE_EDGE` carries reload state and substate on the same ordered lane, and the receiver skips a reload edge during a slot switch. ZoneM retains the currently reported section and coarse reload flag and cancels an active reload when the equipped model changes. A tested stock mapping supplies the local mesh. [Equip and state RPCs](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp) · [Avatar equipment](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp)

The existing `scene.mjs` and bridge already carry every section in the table. Broader support for hyphenated sections would require coordinated changes to identifier validation. Inventory ownership and firing authorization remain with the existing gameplay paths.

### Remote shot audio

The remote sound table covers 26 stock sections. Each selects the first near `snd_shoot` layer from Anomaly 1.5.3 `weapon_sounds.ltx`, resolved through the corresponding weapon INI and its parents. There are 23 distinct samples, verified in `sounds.db0`. For example, the PM, PM Actor, and PB share `pm/pm_shoot1`, while the stock FAL points to `sig550/sig550_shoot`. Playback checks the installed OGG before constructing a sound. One-shot spatial playback uses the existing peer height offset and no emitting game object, which keeps this cosmetic and lets several peers play a shared sample independently.

- **Original X-Ray PvP and pinned Monolith.** The native weapon loads its section's `snd_shoot`, then plays the current shot alias from the firing point on `OnShot`. ZoneM uses the section's world sample and the peer's replicated position. [PvP weapon sound](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponMagazined.cpp) · [Monolith weapon sound](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponMagazined.cpp)
- **xrRazom.** `ACTOR_SHOTS` carries a shell count and a fire ray. Its receiver feeds the count into the equipped native mirror through `fire_mirror_shells`, so its existing firing loop plays stock shot audio. ZoneM's replica is a visual attachment. Play a sample once per observed increase in the server's per-peer shot counter, using the same section only when it is stable across the two observations. [Shot event receiver](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp) · [Mirror firing loop](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp)

The first visible counter is a baseline. Repeated or older counters, ambiguous weapon changes, and unavailable peers are silent. Several shots coalesced in one scene snapshot yield one sound. When a peer leaves the visible list, its baseline is cleared so a later sighting starts fresh. A server counter reset with no observed absence remains ambiguous and is treated as an older counter. The scene carries the current section and coarse counter, so this path covers the normal world sample without per-round spacing, suppressor choice, or stock distance-layer mixing.

For a disposable two-client check, equip a FAL and then an MP-153 on one client. From the observer, verify the model tracks the right hand and the animation returns to the current aim and stance after reloading. In a test session, `animations.txt` includes the active clip and the `reload` phase. `node --test test/renderer.test.mjs` exercises the renderer with mocked Monolith attachments.

## Remote player outfits

From each accepted authoritative peer row, call `zonem_render.outfit(peer.id, peer.outfit)` alongside the existing `equip` and `wounded` calls. Pass the stock section name, or `nil` or `'-'` when the peer has no outfit. Unsupported sections also use the existing replica appearance. The call reports whether the requested section has a verified local model. The body applies the latest request during the regular pose update, including on first sight of a peer. `zonem_render.inspect_outfits()` returns rows with peer ID, requested supported section or `-`, and the active body model path.

| Stock examples | Stock outfit definition | World model under `actors/stalker_neutral` |
| --- | --- | --- |
| `novice_outfit`, `novice_outfit_camo`, `novice_outfit_tourist` | `o_novice.ltx` | `stalker_neutral_1.ogf` |
| `stalker_outfit` | `o_sunrise.ltx` | `stalker_neutral_2.ogf` |
| `nbc_outfit` | `o_nbc.ltx` | `stalker_neutral_2_gp5.ogf` |

The allowlist uses the `actor_visual` records in stock Anomaly 1.5.3. These models use the 47-bone stalker rig and stock movement, combat, and wounded motion sets. The renderer checks the local world mesh before use. The body changes under the existing root, preserving its interpolated position and yaw. The held weapon is recreated on the new body's right-hand bones, and an already wounded replica stays in the grounded idle with its torso available for aid targeting. Active shot, reload, and wound transitions finish before the body changes. See the [loadout audit](renderer-loadout.md#additional-stock-outfits-and-shotguns) for Drought and Predator outfit mappings and the server outfit flag check.

The player bridge now reads the equipped slot 7 section and sends the section name with the scene. The server passes through only recognized section names when the outfit flag is present. The receiving client resolves the mesh locally. This is cosmetic evidence of the reported slot. It cannot grant an item or alter armor protection.
