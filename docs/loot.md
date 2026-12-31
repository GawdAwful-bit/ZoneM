# NPC loot receipts

When the native host confirms an NPC loot transfer, enqueue the item for the authenticated character in the world's SQLite database. The receipt is eligible for delivery until that character acknowledges it. Reconnecting, changing levels, or restarting the server does not change the receipt ID or clear an outstanding grant. Ordinary player drops use their existing path.

## Server integration

Initialize `openLoot(db)` after `openWorld(db)` on the same connection. Call `enqueue(characterId, { id, section, count, condition, ammo })` with a persistent, checkpointed character ID. Assign `id` once with `randomUUID()` when dispatching the host command, then carry it and the character ID through the native confirmation. The numeric native command sequence can restart when a worker restarts. Keep it for matching results within a worker instance and use the UUID for receipt identity.

Store the grant as soon as the host confirms it, even if the player has disconnected. Keep the confirmed result available for retry until the insert succeeds. An identical enqueue is idempotent, including after acknowledgement. Reusing an ID for another character or changing any item field fails. Client messages can request interaction with a corpse and acknowledge receipt IDs. Only host-confirmed results create grants.

Deliver `pending(characterId)` in the scene response. It returns up to eight oldest unacknowledged items by default. Successful socket writes leave receipts pending. Process `acknowledge(characterId, ids)` for the authenticated character before listing pending receipts. Acknowledgements can arrive more than once and in any order. Unknown and foreign IDs have no effect. A malformed batch is rejected before any updates. Keep acknowledged rows as deduplication records for the lifetime of the world database.

## Applying items on the client

Use the server's world ID, persistent character ID, and receipt UUID to scope the client's durable application record. A client that recognizes an applied receipt should acknowledge it again without invoking native inventory creation. Acknowledge a newly applied receipt after successful application and durable recording. Transport retries can repeatedly deliver the same receipt.

The SQLite queue cannot atomically commit with native inventory. If the engine cannot make item creation idempotent or atomically save both the inventory change and the receipt record, crashes can leave delivery ambiguous. Persist an in-progress marker before invoking the engine, and surface ambiguous receipts for reconciliation instead of invoking creation again automatically. This can withhold a grant if the engine stops before creating it. A marker written only after creation risks duplicate items when a crash happens before the marker is written. Rolling back a native save or moving to a different machine without its application records also requires reconciliation for outstanding receipts.

Durability starts at the SQLite commit. A host that removes loot before committing the SQLite row can still lose a grant if it crashes in that interval. Recovering that interval requires durable, replayable host confirmations that correlate with the original receipt and character IDs. The queue does not change how native corpses or inventory are saved.

## Inspecting an existing body

Use the normal interaction key within 2.5 m of a dead replica, away from an engine interaction target. The host lists eligible stock items and assigns a token to each individual entry, including separate tokens for identical items. A list expires after 15 seconds. The client uses the stock mutant loot XML and icon grid for both stalkers and mutants. The rendered human has no native inventory owner for the two-pane trade screen.

The server checks distance, death, level, downed state and optional static geometry again when dispatching a claim. Only one claim can reserve an item token. The host checks ownership again before removing the item. Other viewers lose the same token. Food, attachable items and ammo that can be reconstructed with their original metadata are eligible. Quest items, guns and unsupported item classes stay in the world. An empty list does not generate items.

For mutants the local checks call Anomaly's knife functions. The server also checks the reported tool section, condition and required tier, with the same trust limits as other client inventory observations. An accepted part applies stock tool wear locally. Hunting-kit bonuses and trusted tool ownership across reconnects remain unresolved.

The paired harness flag `--contest` asks two clients to select the same token in the stock widget, holds both until both have a selection, then verifies one accepted claim, one rejection and one acknowledged receipt. The harness reports an empty list separately from a delivery timeout.

On Windows both clients selected the same two-round stack of degraded 12-gauge buckshot from a dead stalker. One client received two rounds, the other received a rejection, and exactly one receipt joined to its matching inventory lot and was acknowledged.
