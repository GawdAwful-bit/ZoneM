# Housing for ZoneM Freeplay

Use the **housing** or **community** set on a dedicated b102 server and its clients. Back up the world first. The module adds a persistent inventory box section. Keep the module installed for worlds containing that section, or restore the pre-module backup before removing it.

## Buy the first house

In Cordon's Rookie Village, use the house south of the main road near the central campfire. Face the west doorway from outside at approximately **X −208, Z −159**. Use the displayed interaction key to review the **25,000 RU** price. Press it again within six seconds to buy. Turn away or walk away to cancel. The owner can walk in or use the entrance prompt. Other players see **Occupied** and the map authority moves them back outside if they enter. The entrance uses the existing opening and an interior boundary. There is no physical locking door animation.

The owner's first entry places one dedicated Anomaly inventory box inside. The regular inventory window handles transfers. The map authority checks both deposits and withdrawals. Ordinary stashes and camps keep their existing behavior. Ownership follows the RayLink identity through reconnects and nickname changes.

## Configure

For optional taxes see [server settings](../zm_estate/README.md). A zero home tax keeps houses indefinitely. Legacy deeds receive a full period on first enabling tax. After an unpaid deadline and grace period, the old locker is sealed and the new owner gets an empty one. Sealed contents remain in the world with no automatic recovery. Back up the world before enabling taxes.

Edit [zm_properties.script](gamedata/scripts/zm_properties.script) in the source package. Each property needs a permanent unique ID, level name, display name, price in whole RU, doorway, outside position, inside entry, locker position and interior bounds. Coordinates use X, Y, Z. Choose clear points on the same level. Keep bounds disjoint and exclude public paths, occupied camps, quest areas and existing stashes. Avoid changing IDs or moving lockers in a live world. Version the package and set together, re-export and distribute the new manifest.

## Persistence and checks

The world server stores the owner digest, price, transaction receipt and balance at purchase in the RayLink world save. It omits this record from join snapshots. The active map receives only the allowed peer and avatar. A repeated purchase with the same receipt returns the original outcome. A debit and ownership change run in one synchronous callback. If a debit throws, the saved balance is compared with the current ledger. An ambiguous outcome keeps the property unavailable for review. There is no second economy or client-side save.

Run `node server/checks/zm_housing.mjs` from the repo root with the check dependencies installed. For a local geometry check, pass the directory containing extracted Cordon level.ai and level.cform to `node server/checks/housing-ground.mjs`. The tests cover Lua behavior and map data. Live interaction, exact box placement, map handoff and recovery after a real process crash still need verification. Use a disposable world first.
