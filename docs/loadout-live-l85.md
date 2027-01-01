# Paired native L85A1 probe

Use two fresh disposable Cordon launcher installations, a fresh private server package, and a stopped native Cordon worker. Start Alpha standing with a free weapon slot and without an L85A1 Alt, a NATO suppressor, or any compatible rounds. Run separately from the AK-74 and MP-133 probes and other inventory or combat trials. The MP-133 paired run passed and provides the reference for checking the owner and the peer independently. [MP-133 result](loadout-live.md#paired-mp-133-reload-and-outfit-handoff)

The probe seeds one stock `wpn_l85_alt`, one `wpn_sil_nato`, and a box of 15 stock FMJ rounds. Alpha verifies the exact world visual and the factory `up_fiftha_l85` upgrade. It observes the suppressor off, attaches the owned suppressor with `weapon_addon_attach`, and waits for the loose item to disappear from ALife and online inventory. Bravo independently checks the exact `wpn_l85_sk3` attachment, its visible body with the baked SUSAT, the hidden scope and launcher bones, and the suppressor turning on. [Stock skin audit](renderer-loadout.md#l85a1-variants-and-the-mp-133-grip-audit)

The paired walk checks the slot-2 armed motion and at least 0.12 m of body displacement and 0.10 m of gun displacement. The gun must remain 0.108–0.166 m from its right-hand anchor with at least 0.94 forward alignment. After the position is restored, the existing native reload action transfers five rounds into the fixture, from 25 loaded and 15 reserve to 30 loaded and 10 reserve. Bravo must observe the standing `reload_0` as a single cycle, at least two samples with 0.01 m of finger movement, and a return to an armed cycle. The final suppressor removal uses the engine's detach call with its spawn flag disabled to discard the probe-owned part. Bravo must see the suppressor turn off while the baked optic remains on the body.

Alpha restores the original active slot, checks the other weapon slot, and releases the exact remaining fixture IDs. The cleanup acknowledgement requires their ALife and online objects to be absent. The driver also asks Bravo to stop observing and removes its nonce-scoped test files. If the game or link closes before acknowledgement, treat cleanup as failed and discard the disposable state.

## Run the paired test

The private runner stages the test driver in both disposable games and removes the driver files during teardown. Use the switch by itself with the two native Cordon clients. Add `--background` for unattended operation.

```powershell
node harness/playtest.mjs --alpha PATH_TO_ALPHA --bravo PATH_TO_BRAVO --server PATH_TO_SERVER --native --worker PATH_TO_STOPPED_CORDON_WORKER --loadout-l85
```

## Reference paths and verification

CoP's `CWeaponMagazined::Attach` sets the native suppressor flag and consumes the standalone item. `CWeapon::UpdateAddonsVisibility` drives the matching bone, and `CActor::g_SetAnimation` selects the single reload cycle for a weapon without three-stage loading. xrRazom reconciles the exact weapon and addon state through `CXrrPeerAvatar::apply_equipped` and feeds reload edges to the native weapon mirror. Pinned Monolith retains the native attachment and magazine operations. Stock Anomaly's `UIInventory:Action_Attach` reaches `weapon_addon_attach` through `utils_item.attach_addon`. ZoneM forwards the held section, attachment mask, and coarse reload flag, so the fixture compares owner-native facts with the recipient's actual model, visible bones, hand transform, and renderer motion diagnostics. [CoP attachment](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponMagazined.cpp#L840-L890) · [CoP visibility](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L1288) · [CoP reload](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorAnimation.cpp#L470-L487) · [xrRazom mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L591) · [xrRazom reload relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L1435-L1453) · [Monolith attachment bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_inventory_owner.cpp#L2291-L2329) · [Monolith magazine reload](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponMagazined.cpp#L489).

The focused offline run passed all 60 tests with the stock L85 fixtures. It covered the three paired probes, the L85 asset audit, and renderer regressions. Run `node --test test/loadout-live-l85.test.mjs test/loadout-live.test.mjs test/loadout-live-shotgun.test.mjs` for the paired probes.

## Paired DX11 result on January 1, 2027

The native two-client Cordon run passed all 75 playtest checks. The `loadoutL85` report and paired runner log agree on the weapon trial, clean departures, and recovery after a server restart.

| Check | Observed result |
| --- | --- |
| Stock draw and suppressor | Alpha drew the factory L85A1 Alt. Its native addon mask and Bravo's actual attachment mask both went `0 → 2 → 0` across attach and detach. Bravo retained the visible `wpn_body` of `wpn_l85_sk3`, whose audited skin contains the baked SUSAT. |
| Armed walking | Bravo played `norm_torso_2_walk_0`. The body moved 0.183 m and the gun moved 0.211 m. The moving sample measured a 0.130 m hand offset and 0.99985 forward alignment. |
| Single reload | Alpha entered native reload state `7` and went from 25 loaded and 15 reserve to 30 loaded and 10 reserve. Bravo played `norm_torso_2_reload_0`, recorded 0.352 m peak finger displacement over 165 samples, and returned to `norm_torso_2_idle_0`. The suppressor stayed visible through the reload. |
| Restoration and cleanup | The cleanup receipt matched all three original fixture IDs and confirmed removal from ALife and online inventory. Alpha restored the original active slot and the other weapon slot matched its starting state. Both clients reconnected after the server restart and later quit cleanly. The surviving client cleared the departing peer's model. |

The live evidence covers the standing L85A1 Alt with one NATO suppressor. The equivalent A1 skins have offline asset coverage. First-person sight alignment, suppressed audio, and the L85A2 family remain outside the live result. [Remaining rifle visual issues](renderer-loadout.md#remaining-stock-rifle-visual-issues)
