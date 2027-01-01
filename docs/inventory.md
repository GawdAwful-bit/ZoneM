# Server-owned stock inventory

The production server calls `world.confirmLoot` after a native host confirms a corpse transfer. A SQLite savepoint commits item ownership and the delivery receipt together. Ground and stash operations below are ledger APIs. The existing native ammo-drop path remains separate until native item IDs can be reconciled.

The ledger tracks whole lots created by trusted stock grants. Each lot preserves its Anomaly section, count, ammunition value, and condition. A lot has one character owner or one dropped location at a time. Ordinary local inventory, starter equipment, and player inventory reports do not create ledger items.

## Initialize and grant

Call `openInventory(db, { isStockSection, isTrustedStash })` after `openWorld(db)` on the same SQLite connection. The stock check must return `true` for an approved section from the trusted host's stock definitions. The optional stash check takes `(level, containerId)` and must return `true` for a recognized native container on that level. Without a stash check, transfers through stashes are disabled.

Call `grant(characterId, grantId, { section, count, ammo, condition })` with a checkpointed character, a stable host-generated UUID, and trusted metadata. The UUID becomes the permanent lot ID. Accepted counts are 1–16, ammunition values are 0–4096, and condition ranges from 0 to 1. `ammo` retains the native ammunition value supplied for each object in the lot. The ledger applies the stock ammo box limits described below. The caller is responsible for metadata checks for other item types.

When a trusted NPC loot result creates a managed lot and a delivery receipt, commit `grant` and `loot.enqueue` in one transaction on the world database. The current NPC receipt format accepts ammunition values up to 100, so use its narrower limit for combined writes. A grant retried with the same UUID and original metadata returns the historical grant result. The same UUID with different metadata or a different original character fails.

## Change ownership

- `drop(characterId, request, itemId, revision, location)` drops the lot held by the character. Use `{ level, x, y, z }` for an authorized ground position or `{ level, containerId }` for an authorized native stash. Supply a stable native container identifier as a string. Resolve transient engine IDs to a trusted durable identity before calling.
- `pickup(characterId, request, itemId, revision)` claims a dropped lot. For stashes, the ledger rechecks the stash's trusted registration before changing ownership.
- `transfer(characterId, request, itemId, revision, targetCharacterId)` moves an owned lot directly to another checkpointed character.
- `owned(characterId)` and `drops(level)` return current lots for server-side inspection. Filter drops for native access and visibility before including them in a client response.

Use the authenticated session's character and validate proximity, level, native interaction, and any required recipient permission before making a change. Pass the revision from the state authorized by those checks. Ownership checks, revision checks, the state change, and recording its result share one transaction. A competing pickup based on the old revision fails after the first pickup commits.

Successful calls return `{ item, replayed }`. Keep each operation's request ID stable across retries. The ID is scoped to the acting character. An identical retry returns the original result, and reusing that request ID with different inputs raises `REQUEST_CONFLICT`. Historical results can contain older revisions. Use current ledger rows when presenting current ownership and reuse durable delivery IDs for retried notifications.

The SQLite transaction covers the ledger and other writes on its own connection. Native inventory changes and game saves require their own reconciliation. The ledger tracks whole lots only. Taking one box out of a two-box lot and reconciling preexisting local inventory are outside this scope.

## Stock shotgun box round limits

New trusted grants for the seven stock 12-gauge `AMMO_S` loot sections require 1–10 shells per box. This covers buckshot (standard, degraded and handmade) and Zhekan slugs (standard and degraded). The pinned Anomaly 1.5.3 `items/weapons/weapon_ammo.ltx` gives all seven a ten-round `box_size`. The native `grant_native` path rejects zero or more than the configured capacity. The ledger now rejects the same values with `INVALID_STOCK_ROUNDS`, so `world.confirmLoot` rolls back both the item and receipt. For a valid request, `count` remains the number of boxes and `ammo` the number of shells in each box.

- CoP PvP sets the exact remainder on a parented ammo entity in `game_sv_mp::SpawnAmmoDifference`. `CWeaponAmmo::net_Spawn` then clamps that entity's round count at the configured box capacity. [CoP round delivery](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L858-L869) · [CoP native capacity](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponAmmo.cpp#L104-L117)
- xrRazom's `XrrItemSnapshot` captures the live box's `m_boxCurr` and applies that exact count to the native spawn entity. The ZoneM ledger has to retain a count the receiving game can materialize, since its durable receipt carries the count across a new process. [xrRazom capture](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L318-L327) · [xrRazom spawn record](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L642-L656)
- Pinned Monolith retains the native clamp. ZoneM's receiving client checks capacity before spawning, so keeping an oversized receipt would leave that delivery pending. The durable grant now checks before inserting a new lot. [Monolith native capacity](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponAmmo.cpp#L142-L156) · [ZoneM native grant](../client/gamedata/scripts/zonem.script#L847-L855)

Run `node --test test/inventory-shotgun.test.mjs test/inventory.test.mjs test/depletion.test.mjs`. The tests audit the seven stock definitions when the pinned extraction is present, verify receipt rollback and valid retries, and confirm that a fall from 20 to 13 buckshot rounds yields one full and one three-round box for a fresh game run. The tests use the live inventory adapter and SQLite without running a game. This change applies to new grants. Previously committed invalid rows still require explicit reconciliation. The wider stock ammo audit below extends this initial shotgun check. Native reload versus consumption and game verification remain open.

## Stock ammo box round limits

The ledger checks all 101 Anomaly 1.5.3 sections that meet the native corpse-loot ammo grant rule. For a new lot, `ammo` must be an integer from 1 to the section's configured `box_size`. `count` is the number of objects and `count * ammo` is the total native reserve represented by the lot. A violation returns `INVALID_STOCK_ROUNDS` and rolls back the corresponding confirmed loot receipt. A retry with corrected metadata can use the same ID after rollback. An existing receipt replays its original metadata. Historical invalid rows still require explicit reconciliation.

The [offline audit](../harness/inventory-ammo-stock.mjs) follows the stock `system.ltx` include tree and resolves inheritance for `class`, `box_size`, `inv_grid_x` and `quest_item`. Stock `_g.script::Parse_ITM` builds the ammo lookup from the inherited inventory grid and box size. The ZoneM native adapter uses `AMMO_S`, rejects quest items and requires a positive capacity up to its 100-round protocol limit. The matching configured caps are 1, 6, 8, 10, 14, 15, 16 and 50. The audit resolves the inherited ten-round `ammo_12x76_zhekan_heli` definition, and the zero-size `ammo_binoc` proxy and `AMMO`-class darts fall outside the grant rule. Caps constrain the existing trusted grants. Item authorization continues to use the native host and the existing stock check. [ZoneM native grant](../client/gamedata/scripts/zonem.script#L779-L855)

The reference decisions in the shotgun section also apply here. CoP PvP's `ChargeAmmo` uses the exact ammo section's `box_size` when computing the remainder to spawn. xrRazom snapshots carry the native per-box count and write it to the parented ammo entity. Pinned Monolith resolves section inheritance and clamps the count to that config's capacity on spawn. The ZoneM ledger validates the exact box size before committing the durable grant, so the receiving bridge can materialize that count without clamping. [CoP per-section calculation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L733-L775) · [xrRazom ammo snapshot](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L318-L327) · [Monolith inheritance](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrCore/Xr_ini.cpp#L1048-L1098) · [Monolith native capacity](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponAmmo.cpp#L142-L156)

~~~powershell
node harness/inventory-ammo-stock.mjs
node --test test/inventory-ammo-stock.test.mjs test/inventory-shotgun.test.mjs test/inventory.test.mjs test/depletion.test.mjs
~~~

The first command prints the data literal kept in `src/inventory.mjs`. It uses the private stock extraction by default and accepts `--configs` for another extracted 1.5.3 copy. `ZONEM_STOCK_CONFIGS` overrides the test's extraction path. The existing dedicated package already copies `src/inventory.mjs`. The audit and stock configs are development inputs.

The offline tests compare all 101 entries to the extraction, exercise grant limits and receipt rollback for every section, and prove that 33 remaining .45 ACP rounds restore as two 14-round boxes and a five-round box. They also check old receipt replay and valid bandage and medkit grants. The live engine round trip for these additional calibres and distinguishing observed reloads from irreversible round loss remain open.
