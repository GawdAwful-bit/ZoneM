# NPC loot receipts

When the native host confirms an NPC loot transfer, enqueue the item for the authenticated character in the world's SQLite database. The receipt is eligible for delivery until that character acknowledges it. Reconnecting, changing levels, or restarting the server does not change the receipt ID or clear an outstanding grant. Ordinary player drops use their existing path.

## Server integration

Initialize `openLoot(db)` after `openWorld(db)` on the same connection. Call `enqueue(characterId, { id, section, count, condition, ammo })` with a persistent, checkpointed character ID. Assign `id` once with `randomUUID()` when dispatching the host command, then carry it and the character ID through the native confirmation. The numeric native command sequence can restart when a worker restarts. Keep it for matching results within a worker instance and use the UUID for receipt identity.

Store the grant as soon as the host confirms it, even if the player has disconnected. Keep the confirmed result available for retry until the insert succeeds. An identical enqueue is idempotent, including after acknowledgement. Reusing an ID for another character or changing any item field fails. Client messages can request interaction with a corpse and acknowledge receipt IDs. Only host-confirmed results create grants.

Deliver `pending(characterId)` in the scene response. It returns up to eight oldest unacknowledged items by default. Successful socket writes leave receipts pending. Process `acknowledge(characterId, ids)` for the authenticated character before listing pending receipts. Acknowledgements can arrive more than once and in any order. Unknown and foreign IDs have no effect. A malformed batch is rejected before any updates. Keep acknowledged rows as deduplication records for the lifetime of the world database.

## Applying items on the client

The dedicated server retains ownership in SQLite. A fresh ZoneM game requests live state on join. The server sends pages of up to eight owned items, including items whose original deliveries were already acknowledged. Restoring an item to an empty game does not mint a second grant. Acknowledging a page advances the session cursor. The bridge remembers applied IDs in memory for the life of that game, so a connection retry can acknowledge the same page without adding a second copy. The launcher never loads a player save or uses a local file to prove ownership.

The server polls the current counts of owned sections in groups of eight. After observing a complete initial count it can apply subsequent decreases, capped at the recorded balance. A larger observation cannot credit inventory. Spent lots are excluded on a fresh join and partially spent ammo is split into full and partial boxes. An observed decrease alone cannot distinguish use from a drop, reload or sale. Interrupted observations, modified clients, multi-use charges and starting equipment still need a fully authoritative transaction path. Treat this as a development build.

Durability starts at the SQLite commit. A host that removes loot before committing the SQLite row can still lose a grant if it crashes in that interval. Recovering that interval requires durable, replayable host confirmations that correlate with the original receipt and character IDs. The queue does not change how native corpses or inventory are saved.

## Inspecting an existing body

Use the normal interaction key within 2.5 m of a dead replica, away from an engine interaction target. The host lists eligible stock items and assigns a token to each individual entry, including separate tokens for identical items. A list expires after 15 seconds. The client uses the stock mutant loot XML and icon grid for both stalkers and mutants. Both species intentionally share the panel. The rendered human has no native inventory owner for the two-pane trade screen.

### Search prompt and corpse position

CoP and Monolith `ActorInput.cpp` route a body search to `CUIGameSP::StartCarBody` with a native inventory owner. The PvP match has no counterpart for a server-owned model attachment. Anomaly's `UIInventory:LMode_ResetInventories` expects a real partner when parsing the corpse inventory. xrRazom requests the container from the host in `xrr_container_sync.cpp` and mirrors objects. Its `xrr_corpse_sync.cpp` sends a settled frame when the physics shell sleeps. ZoneM shares the stock `ui_mutant_loot.xml` grid and keeps host approval for each token. The stock `dead_character_use` string appears via `actor_menu.set_msg` with the player's Use binding. A native interaction or targeted revive takes priority.

A dead stalker's root shifted 0.61 m in 300 live samples over roughly 30 seconds. The worker exports a position with no sleep flag or per-bone pose. The server keeps the first reported pose for continuous observations of the same corpse within one metre of that point and half a metre vertically. Larger movements, fresh identities, stale frames, revival and removal release the anchor. This keeps late viewers and loot checks aligned. Smaller genuine movements may be hidden. Native ragdoll replication and dragging remain open.

The DX11 `--powers` fixture reported “Search body (F)” from the stock notification path with a synthetic corpse. The client test verifies a rebound key, native object priority, pending requests and an open panel. The population test checks two viewpoints and the authority lookup against the measured drift and tests resets. A repeat of the original internet encounter is still needed.

The server checks distance, death, level, downed state and optional static geometry again when dispatching a claim. Only one claim can reserve an item token. The host checks ownership again before removing the item. Other viewers lose the same token. Food, attachable items and ammo that can be reconstructed with their original metadata are eligible. Quest items, guns and unsupported item classes stay in the world. An empty list does not generate items.

For mutants the local checks call Anomaly's knife functions. The server also checks the reported tool section, condition and required tier, with the same trust limits as other client inventory observations. An accepted part applies stock tool wear locally. Hunting-kit bonuses and trusted tool ownership across reconnects remain unresolved.

The paired harness flag `--contest` asks two clients to select the same token in the stock widget, holds both until both have a selection, then verifies one accepted claim, one rejection and one acknowledged receipt. The harness reports an empty list separately from a delivery timeout.

On Windows both clients selected the same two-round stack of degraded 12-gauge buckshot from a dead stalker. One client received two rounds, the other received a rejection, and exactly one receipt joined to its matching inventory lot and was acknowledged.

With --contest --lag --held --firing both games passed the remote pistol firing check and resumed their original characters after a forced interruption. After a server restart a native stalker died in both clients. Both games attempted the same 7.62×54 round. One received it and one was refused. This verifies contention after recovery. A disconnect in the middle of the engine removal and database commit remains unverified.

## First search of a dead stalker

A host-authorized inspect follows Anomaly's first-search path in xr_motivator.script. The worker checks the persistent death_dropped marker and calls death_manager.create_release_item on the exact dead stalker only if unprepared. It waits at least 160 ms for native attachments and checks the same corpse registration again before enumerating eligible items. It never clears the marker or rerolls an empty result. Mutants retain their separate stock harvest path. The worker does not open a local inventory window or run the worker actor's money or reputation callbacks.

In an instrumented two-client run with added delay the stock generator ran once and set its persistent marker. The first inspection found six eligible items. Both players received the same six tokens and selected the same faction patch. One native transfer succeeded and the server recorded one acknowledgment. The two earlier empty inventories were uninstrumented, so their exact cause remains unknown. Weapons, outfits and unrestricted item metadata still need transfer support. Run the paired harness with `--native --worker <folder> --lag --contest --death --held --firing --reload` against disposable games.

In two Windows runs on 0.6.5 with a delayed relay, both clients displayed `Search body (F)` before the harness opened the stock panel. Each run selected the same item token on both clients. Exactly one native transfer and one character acknowledgement followed in each run. The [compact trace](network-timing.md#two-native-clients-on-065) includes the second run. The check reads the live HUD action text. It does not measure whether every camera angle keeps the body under the reticle.
