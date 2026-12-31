# Remote outfit and held AK-74 fidelity

[`zonem_loadout.script`](../client/gamedata/scripts/zonem_loadout.script) provides local model selection and addon visibility for the stock AK-74 family. It also maps 13 stock outfit sections to their exact `actor_visual` models. The renderer, launcher installer and server outfit list now use these selections.

## How the renderer chooses parts

The scene accepts 13 local outfit identifiers and still requires the outfit pose flag. Unknown paths and missing assets use the existing actor fallback. Player gear preserves the exact held section, including the optic and weapon variant. The model is first mounted hidden. The renderer checks all three addon bones before it makes the child visible. An unsuccessful update hides the child until the next successful readback.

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

## Local inventory report

Use `zonem_loadout.inspect_weapon(item)` on the exact online inventory item that shows the unexpected icon. It returns `section`, the expected `optic`, the existing ZoneM-order native `addons` mask, sorted `upgrades`, `launcher_upgrade` and the derived `visual_mask`. Missing native data leaves the corresponding field `nil`. In the stock Lua inventory UI, icon layers come from the reported section and the upgrade marker checks `iterate_installed_upgrades`. ZoneM's current give path calls stock `alife_create_item(section, actor)` with the exact selected section. The scoped or custom item, an upgraded base item, and an incorrect display of a clean base item require different fixes. A clean `wpn_ak74` should report zero addon bits and an empty upgrade array. The reported local symptom still needs this readout from a disposable live run. [Give path](../client/gamedata/scripts/zonem_admin.script#L182), [Monolith installed-upgrade query](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_inventory_owner.cpp#L2386-L2399), [spawn upgrade loading](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/inventory_item_upgrade.cpp#L135-L151).

## Engine references

- CoP stores weapon addon state on the network object and applies scope, suppressor and launcher visibility as part of the native weapon lifecycle. The outfit applies its configured actor visual to the owner. That supports using the exact section plus addon state for an attachment replica. [CoP weapon state](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L518), [CoP visibility](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L1288), [CoP outfit visual](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomOutfit.cpp#L228).
- xrRazom applies the relayed equipped visual and maintains native weapon mirrors. Its item snapshot carries upgrades, addon bits and scope identity separately. ZoneM's existing attachment protocol supplies exact sections and presence bits, so the helper uses verified local models and optional diagnostic facts. [xrRazom avatar loadout](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L593), [xrRazom item snapshot](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L641-L665).
- Pinned Monolith implements the world visibility rules in `CWeapon` and exports attachment `bone_id`, `bone_visible`, and `set_bone_visible`. The helper uses those attachment calls and checks the result before letting the caller reveal the child. [Monolith weapon visibility](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Weapon.cpp#L2133-L2212), [Monolith attachment bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_script.cpp#L67-L73).
