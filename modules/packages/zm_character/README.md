# First-time character creator

With `zm_character` 1.1.0 on a ZoneM dedicated server, first-time players start on an editable gear screen. Set the nickname in the launcher. Choose **Faction** to open the Anomaly emblem grid. Hover over a badge for its name. Esc closes the picker. Switching factions resets the kit and refreshes relations, starting money and equipment. Click an item to purchase it and click a purchased item in the inventory to refund it. The included kit stays in the inventory.

**Review** shows the draft. **Back** keeps your selections. **Enter Zone** submits once. Returning players resume their character. A zero-point hardcore replacement keeps the native empty-kit rule.

The nine standard Anomaly factions are available when their loadout and starting points exist. The server validates the selection and uses RayLink's kit planner for item limits, prices, money and spawn choice. It initializes the new character's native personal faction record before the first save. Existing characters, the world's default faction and later faction changes retain their native behavior.

RayLink b102 passes the world faction to Lua regardless of the first field of CharChoice. The module uses one reserved word in the purchase list for a non-default faction. The server removes that word before RayLink validates or grants any items. The engine log can therefore show the world faction and count one extra entry. See the server's `[zm_character]` and `[coop-char]` lines for the character and kit. This module needs matching client and server files. Stock RayLink remains unchanged.

## Checks

Run `node server/checks/zm_character.mjs` from the repository root. Pass an optional path to a shipped b102 `coop_menu_char.script` to use that build. The tests cover picker callbacks, budgets, item counts, refunds, offer changes, refusals, replay, server validation and isolation of other characters.

For an authorized, disposable loopback community server with a fresh world, build the launcher checks in Release, then run `pwsh -STA -File launcher/checks/Return.Tests.ps1 -Game PATH -Port PORT -SubmitDisposableCharacter`. This submits a real character to that disposable world and stops at receipt of the world. The probe invokes UI handlers directly. It does not drive a hardware mouse. The default check leaves without submitting. To verify persistence after the server saves and stops, add `launcher/checks/zm_saved_check.script` only to its disposable gamedata scripts, restart it without players and inspect the server game log for `[ZoneM save check]`. Do not ship either probe.
