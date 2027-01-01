# Server-owned stock inventory

The production server calls `world.confirmLoot` after a native host confirms a corpse transfer. A SQLite savepoint commits item ownership and the delivery receipt together. Ground and stash operations below are ledger APIs. The existing native ammo-drop path remains separate until native item IDs can be reconciled.

The ledger tracks whole lots created by trusted stock grants. Each lot preserves its Anomaly section, count, ammunition value, and condition. A lot has one character owner or one dropped location at a time. Ordinary local inventory, starter equipment, and player inventory reports do not create ledger items.

## Initialize and grant

Call `openInventory(db, { isStockSection, isTrustedStash })` after `openWorld(db)` on the same SQLite connection. The stock check must return `true` for an approved section from the trusted host's stock definitions. The optional stash check takes `(level, containerId)` and must return `true` for a recognized native container on that level. Without a stash check, transfers through stashes are disabled.

Call `grant(characterId, grantId, { section, count, ammo, condition })` with a checkpointed character, a stable host-generated UUID, and trusted metadata. The UUID becomes the permanent lot ID. Accepted counts are 1–16, ammunition values are 0–4096, and condition ranges from 0 to 1. `ammo` retains the native ammunition value supplied for each object in the lot. The ledger also checks the stock shotgun boxes described below. The caller is responsible for other section-specific checks such as magazine or box capacity.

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

Run `node --test test/inventory-shotgun.test.mjs test/inventory.test.mjs test/depletion.test.mjs`. The tests audit the seven stock definitions when the pinned extraction is present, verify receipt rollback and valid retries, and confirm that a fall from 20 to 13 buckshot rounds yields one full and one three-round box for a fresh game run. The tests use the live inventory adapter and SQLite without running a game. This change applies to new grants. Previously committed invalid rows still require explicit reconciliation. Native reload versus consumption, other calibres, classes outside the seven listed sections, and native game verification remain separate.
