# Server-owned stock inventory

The production server calls `world.confirmLoot` after a native host confirms a corpse transfer. A SQLite savepoint commits item ownership and the delivery receipt together. Ground and stash operations below are ledger APIs. The existing native ammo-drop path remains separate until native item IDs can be reconciled.

The ledger tracks whole lots created by trusted stock grants. Each lot preserves its Anomaly section, count, ammunition value, and condition. A lot has one character owner or one dropped location at a time. Ordinary local inventory, starter equipment, and player inventory reports do not create ledger items.

## Initialize and grant

Call `openInventory(db, { isStockSection, isTrustedStash })` after `openWorld(db)` on the same SQLite connection. The stock check must return `true` for an approved section from the trusted host's stock definitions. The optional stash check takes `(level, containerId)` and must return `true` for a recognized native container on that level. Without a stash check, transfers through stashes are disabled.

Call `grant(characterId, grantId, { section, count, ammo, condition })` with a checkpointed character, a stable host-generated UUID, and trusted metadata. The UUID becomes the permanent lot ID. Accepted counts are 1–16, ammunition values are 0–4096, and condition ranges from 0 to 1. `ammo` retains the native ammunition value supplied for each object in the lot. The caller is responsible for section-specific checks such as magazine or box capacity.

When a trusted NPC loot result creates a managed lot and a delivery receipt, commit `grant` and `loot.enqueue` in one transaction on the world database. The current NPC receipt format accepts ammunition values up to 100, so use its narrower limit for combined writes. A grant retried with the same UUID and original metadata returns the historical grant result. The same UUID with different metadata or a different original character fails.

## Change ownership

- `drop(characterId, request, itemId, revision, location)` drops the lot held by the character. Use `{ level, x, y, z }` for an authorized ground position or `{ level, containerId }` for an authorized native stash. Supply a stable native container identifier as a string. Resolve transient engine IDs to a trusted durable identity before calling.
- `pickup(characterId, request, itemId, revision)` claims a dropped lot. For stashes, the ledger rechecks the stash's trusted registration before changing ownership.
- `transfer(characterId, request, itemId, revision, targetCharacterId)` moves an owned lot directly to another checkpointed character.
- `owned(characterId)` and `drops(level)` return current lots for server-side inspection. Filter drops for native access and visibility before including them in a client response.

Use the authenticated session's character and validate proximity, level, native interaction, and any required recipient permission before making a change. Pass the revision from the state authorized by those checks. Ownership checks, revision checks, the state change, and recording its result share one transaction. A competing pickup based on the old revision fails after the first pickup commits.

Successful calls return `{ item, replayed }`. Keep each operation's request ID stable across retries. The ID is scoped to the acting character. An identical retry returns the original result, and reusing that request ID with different inputs raises `REQUEST_CONFLICT`. Historical results can contain older revisions. Use current ledger rows when presenting current ownership and reuse durable delivery IDs for retried notifications.

The SQLite transaction covers the ledger and other writes on its own connection. Native inventory changes and game saves require their own reconciliation. The ledger tracks whole lots only. Taking one box out of a two-box lot and reconciling preexisting local inventory are outside this scope.
