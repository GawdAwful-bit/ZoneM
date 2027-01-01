# Remote outfits and held weapons

The loadout script resolves fixed stock world models from reported section names. It applies addon visibility for the AK-74 and L85A1 families and supplies grip and animation data for three additional shotguns. It maps 15 stock outfit sections to their exact `actor_visual` models. The scene forwards all 15 sections. [Loadout script](../client/gamedata/scripts/zonem_loadout.script)

## How the renderer chooses parts

The scene accepts 15 local outfit identifiers and requires the outfit pose flag. Unknown paths and missing assets use the existing actor fallback. Player gear preserves the exact held section, including the optic and weapon variant. The model is first mounted hidden. For the AK-74 and L85A1 families, the renderer checks all three addon bones before it makes the child visible. An unsuccessful addon update hides the child until the next successful readback.

The scene mask uses 1 for a scope, 2 for a suppressor and 4 for a launcher. A scope on the plain AK-74 section stays hidden even if that bit is stale. The explicit PSO-1 variant uses the scope bone. A different section cannot supply an attachment mask. The full script ships in the payload and is checked by installation, startup and updates. The local stock mesh audit and Lua tests cover mounting, masking, failed updates and recovery. Verify the models on both players' PCs before claiming visual parity.

## Stock evidence

The pinned `w_ak74.ltx` selects `wpn_ak74.ogf` for `wpn_ak74`. The stock item has empty `installed_upgrades`, disabled scope and launcher statuses, and an attachable TGP-A suppressor. The world OGF still contains PSO-1, suppressor and launcher geometry skinned separately to `wpn_scope`, `wpn_silencer` and `wpn_launcher`. A naked attachment bypasses `CWeapon::UpdateAddonsVisibility`, so showing that OGF without successfully masking the child can produce the fully accessorized appearance.

| Exactly reported stock section | World model and visibility |
| --- | --- |
| Plain, Alt, Custom, Modern, Old | Stock base or its `sk3`, `sk1`, `sk2`, or `sk6` counterpart. Hide PSO-1 geometry. Show suppressor and launcher only when the matching native report confirms them. |
| PSO-1 section on base, Alt, Custom, or Modern | Inherited stock world model with its `wpn_scope` bone shown. |
| 1P29 section on base, Alt, Custom, or Modern | Distinct stock 1P29 world model with its `wpn_scope` bone shown. |
| Kobra section on base, Alt, Custom, or Modern | Distinct stock Kobra world model. The Kobra geometry is skinned to `wpn_body` and the optional scope bone stays hidden. |

Alt, Custom and Modern have `up_fiftha_ak74` installed by config. Old uses `up_fiftha_ak74_old` for the same attachment capability. The upgrade enables the launcher slot and is independent of whether a launcher is attached. Custom and Modern stock configs also include their own other installed upgrades. The helper selects those appearances by exact section, without treating an ordinary upgrade purchase as a skin change.

The offline asset check compared the helper to the private unpacked config and OGF files for 17 rifle sections and 13 outfit sections, covering 24 distinct meshes. The selected outfits contain the 47-bone animated stalker rig, both right-hand grip bones, and the stock stalker animation reference. Each rifle has the expected six-bone rigid rig. The OGF checks confirmed which bone actually drives each accessory surface. For another local audit, extract the relevant files privately from `meshes_dynamics.db0` and `meshes_actors.db0`, then pass the OGF paths to the [reader](../harness/renderer-loadout-audit.mjs).

```powershell
node harness/renderer-loadout-audit.mjs 'E:\PrivateMeshes\meshes\dynamics\weapons\wpn_ak74\wpn_ak74.ogf' 'E:\PrivateMeshes\meshes\dynamics\weapons\wpn_ak74\wpn_ak74_kobra.ogf'
node --test test/renderer-loadout.test.mjs test/renderer.test.mjs test/replicas.test.mjs
```

## Additional stock outfits and shotguns

| Section | Stock config | Exact world mesh | Third-person reload |
| --- | --- | --- | --- |
| `stalker_drought_outfit` | `o_sunrise.ltx` | `actors/stalker_neutral/stalker_neutral2c_merc.ogf` | Uses the held weapon's slot |
| `stalker_predator_outfit` | `o_sunrise.ltx` | `actors/stalker_neutral/stalker_neutral2apex.ogf` | Uses the held weapon's slot |
| `wpn_bm16_full` | `w_bm16.ltx` | `dynamics/weapons/wpn_bm16/wpn_bm16_full.ogf` | Slot 3, single cycle |
| `wpn_mp133` | `w_mp133.ltx` | `dynamics/weapons/wpn_mp133/wpn_mp133.ogf` | Slot 9, open, load, close |
| `wpn_protecta_camo` | `w_protecta.ltx` | `dynamics/weapons/wpn_protecta/wpn_protecta_sk1.ogf` | Slot 10, open, load, close |

The offline audit read both outfit models from `meshes_actors.db0` and all three weapon models from `meshes_dynamics.db0` in the local full Anomaly 1.5.3 archive. Both outfits expose the two right-hand grip bones and the head on a 47-bone rig with the stock stalker animation reference. The weapon configs resolve to `hand_dependence = 1` with scope, suppressor, and grenade launcher disabled. The corresponding models contain no optional addon geometry. The stock stalker OMF index confirms `reload_0` for slot 3 and `reload_0` through `reload_2` for slots 9 and 10 in both stances. The loading cycles loop and the other reload clips end, as indicated by Monolith's `esmStopAtEnd` flag. Those choices agree with the native `tri_state_reload` settings and reuse the current renderer's slot handling.

CoP's `CActor::g_SetAnimation` selects its reload cycle from the native weapon state and substate. Its `CCustomOutfit::ApplySkinModel` takes the equipped item's configured visual, with a team skin override when configured. xrRazom's `CXrrPeerAvatar::apply_equipped` swaps the relayed visual and calls `ensure_weapon` for a native mirror. Its ordered `WPN_STATE_EDGE` applies the sender-checked state and substate to that mirror. Pinned Monolith's `CWeaponShotgun::Load` and `CActor::g_SetAnimation` retain the native staged reload path. ZoneM's scene has the section and a reload flag. It resolves a local mesh and uses the existing coarse staged loop, so shell count and exact native reload timing remain unavailable. [CoP animation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorAnimation.cpp#L435-L488) · [CoP outfit](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomOutfit.cpp#L228-L261) · [xrRazom mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L591) · [xrRazom relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L1435-L1453) · [Monolith reload](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ActorAnimation.cpp#L524-L540).

The existing weapon field accepts the three shotgun sections. The scene server relays both outfit sections while the outfit flag is set and clears the appearance on unequip or an unknown variant. The opt-in paired MP-133 probe checks native shell loading, peer reload cycles, grip on both outfits, and interruption while crouched. A disposable DX11 run of that probe is pending. Remote shot audio has a separate allowlist. [Scene relay](../src/scene.mjs) · [Paired shotgun probe](loadout-live.md#paired-mp-133-reload-and-outfit-handoff)

All 58 focused tests passed with the stock fixtures. Run them with `node --test test/renderer-stock-shotguns.test.mjs test/renderer-loadout.test.mjs test/renderer.test.mjs test/replicas.test.mjs test/scene.test.mjs`. To also check stock assets, set all three fixture paths below. Keep the fixtures outside tracked files and use files extracted from the stock archives.

| Environment variable | Private input |
| --- | --- |
| `ZONEM_LOADOUT_CONFIGS` | Stock `configs` directory, with `defines.ltx` and `items/` |
| `ZONEM_LOADOUT_MESHES` | Stock `meshes` directory, with the five world OGFs at the paths above |
| `ZONEM_LOADOUT_MOTION_INDEX` | Existing local motion index JSON with `motionIndex['actors/stalker_animation.omf'].clips` |

## L85A1 variants and the MP-133 grip audit

| Stock section | World mesh under `dynamics/weapons/wpn_l85/` |
| --- | --- |
| `wpn_l85` | `wpn_l85.ogf` |
| `wpn_l85_alt` | `wpn_l85_sk3.ogf` |
| `wpn_l85_custom` | `wpn_l85_sk1.ogf` |
| `wpn_l85_modern` | `wpn_l85_sk2.ogf` |

All four resolve through `w_l85.ltx` to animation slot 2, `hand_dependence = 1`, position `(-0.026, -0.135, 0)` and zero orientation. The stock actor bank has a finite `reload_0` in both stances. The world-model skin audit found the body and SUSAT surfaces weighted to `wpn_body`, and the NATO suppressor weighted to `wpn_silencer`. The `up_fiftha_l85` upgrade enables installing that suppressor. The renderer only shows it when the exact held section reports the attached bit. The L85A2 uses different multi-link world meshes that still need a skin audit.

The MP-133 config has a six-shell tube and native three-stage reload. Its world mesh has one `wpn_body` bone and one surface. The Drought and Predator meshes both have the chain `bip01_r_hand` → `bip01_r_finger1` → `bip01_r_finger11`. With the stock offset `(-0.024, -0.097, 0)` and pitch `-4°`, the rigid grip predicts an anchor offset of 0.100 m and forward alignment of about 0.998. The paired probe samples those quantities and reads the owner's actual magazine and reserve. The L85A1 world mesh contains a `magazin` bone with no surfaces weighted to it. The MP-133 and L85A1 are rendered as rigid attachments. [Paired probe](loadout-live.md#paired-mp-133-reload-and-outfit-handoff)

CoP and pinned Monolith both use the secondary right-hand bone in `CWeapon::UpdateXForm` for `hand_dependence = 1` and choose the actor's reload cycle from the native weapon state. xrRazom creates a native weapon mirror in `CXrrPeerAvatar::apply_equipped` and applies sender-checked reload substates through `WPN_STATE_EDGE`. ZoneM uses the same right-hand basis with a local rigid mesh. It uses one stock slot-2 torso cycle for the L85A1 and the existing staged slot-9 cycles for the MP-133. The scene's coarse reload flag supplies no shell-by-shell animation or first-person magazine timing. [CoP weapon transform](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L95-L158) · [CoP reload](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorAnimation.cpp#L470-L487) · [xrRazom equipment mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L591) · [xrRazom relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L1435-L1453) · [Monolith weapon transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L184-L250) · [Monolith shotgun states](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponShotgun.cpp#L115-L153).

All 59 focused tests passed with the private stock fixtures. For a targeted rerun, use `node --test test/renderer-stock-l85.test.mjs test/renderer-loadout.test.mjs test/renderer.test.mjs`. For the stock asset check, point `ZONEM_L85_CONFIGS` at the unpacked `configs` directory and `ZONEM_L85_MESHES` at the private `meshes` directory. Include the four L85A1 OGFs, the MP-133 OGF and the two outfit OGFs at their stock relative paths. Set `ZONEM_L85_MOTION_INDEX` to the extracted stock actor motion index JSON. Native L85A1 grip and reload playback still need a paired DX11 run.

## Local inventory report

Use `zonem_loadout.inspect_weapon(item)` on the exact online inventory item that shows the unexpected icon. It returns `section`, the expected `optic`, the native `addons` mask in ZoneM order, sorted `upgrades`, `launcher_upgrade` and the derived `visual_mask`. Missing native data leaves the corresponding field `nil`. The stock inventory UI takes icon layers from the reported section and checks `iterate_installed_upgrades` for the upgrade marker. ZoneM's give path calls stock `alife_create_item(section, actor)` for the selected section. The December 31 paired DX11 run observed one clean owner-side `wpn_ak74` with zero addon bits and zero installed upgrades. Bravo saw no scope, suppressor or launcher while Alpha walked. The inventory icon itself still needs separate evidence. [Paired DX11 result](loadout-live.md#paired-dx11-result-on-december-31) · [Give path](../client/gamedata/scripts/zonem_admin.script#L182) · [Monolith installed-upgrade query](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_inventory_owner.cpp#L2386-L2399).

## Engine references

- CoP stores weapon addon state on the network object and applies scope, suppressor and launcher visibility as part of the native weapon lifecycle. The outfit applies its configured actor visual to the owner. That supports using the exact section plus addon state for an attachment replica. [CoP weapon state](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L518), [CoP visibility](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L1288), [CoP outfit visual](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomOutfit.cpp#L228).
- xrRazom applies the relayed equipped visual and maintains native weapon mirrors. Its item snapshot carries upgrades, addon bits and scope identity separately. ZoneM's existing attachment protocol supplies exact sections and presence bits, so the helper uses verified local models and optional diagnostic facts. [xrRazom avatar loadout](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L593), [xrRazom item snapshot](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L641-L665).
- Pinned Monolith implements the world visibility rules in `CWeapon` and exports attachment `bone_id`, `bone_visible`, and `set_bone_visible`. The helper uses those attachment calls and checks the result before letting the caller reveal the child. [Monolith weapon visibility](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L2133-L2212), [Monolith attachment bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_script.cpp#L67-L73).
