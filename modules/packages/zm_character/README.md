# First-time character creator

Select `zm_character` version `1.0.0` in an optional module set. A character offer from RayLink opens **Faction**, **Starting gear**, then **Review**. **Back** preserves the current kit, and **Enter Zone** confirms it once. A replacement offer with zero points shows the native hardcore notice and an empty kit. Returned offers show RayLink’s reason and reopen gear selection. The backing kit and balance refresh when the offer changes.

The choices come from the host’s faction and budget and the native Anomaly loadout definitions. Configure allowed options through the matching RayLink and Anomaly data distributed to both sides. The starting-area preview uses the data available to the native form. The host can resolve the actual spawn through its join settings and world state.

The package uses the b102 DXML startup hook and the native character window at both aspect ratios. As in b102, the `-coop_autochoose` flag can answer an offer without a form. Players who already have a character resume through RayLink’s usual join flow.

Run `node server/checks/zm_character.mjs` from the repository root. An optional argument can point at the shipped b102 `coop_menu_char.script` to run the same harness against that build. The harness stubs the engine’s UI and session APIs and covers the native offer and response contract. Live layout, input focus and a real pre-join session still need in-client verification.
