# Housing for ZoneM Freeplay

Use the **housing** or **community** set on a dedicated b102 server and its clients. Back up the world first. The module adds persistent storage and repair objects. Keep it installed for worlds containing those sections, or restore the pre-module backup before removing it.

## Buy a home

The [location guide](../../SITES.md) lists every approach. Some homes occupy a single room or floor. The rest of the building stays public.

In Cordon's Rookie Village, use the house south of the main road near the central campfire. Face the west doorway from outside at approximately **X −208, Z −159**. Use the displayed interaction key to review the **25,000 RU** price. Press it again within six seconds to buy. Turn away or walk away to cancel.

Once owned, the house receives a fixed door, shutters and timber repairs at no extra charge. This includes existing deeds. Face the door and press **Use** to enter or leave. The server moves the owner between the two sides of the door. It has no swing animation. Other players see **Occupied** and the map authority moves them outside if they get in. The timber provides physical cover. Ammunition can penetrate wood under the engine’s normal material rules. On release, the map removes the added panels and leaves the original structure in place.

The map checks existing objects by section and position, waits for players to clear the opening, and replaces missing pieces when someone is nearby. Server operators can specify repairs per house in the property definition. Each row lists the model key, X, Y, Z, heading and bank in degrees. Match the model pivot and validate coverage for every new site. Keep clear of original door swings, NPC jobs and player routes. The game still uses its original AI navigation graph.

The owner's first entry places one dedicated Anomaly inventory box inside. The regular inventory window handles transfers. The map authority checks both deposits and withdrawals. Ordinary stashes and camps keep their existing behavior. Ownership follows the RayLink identity through reconnects and nickname changes.

## Configure

For optional taxes see [server settings](../zm_estate/README.md). A zero home tax keeps houses indefinitely. Legacy deeds receive a full period on first enabling tax. After an unpaid deadline and grace period, the old locker is sealed and the new owner gets an empty one. Sealed contents remain in the world with no automatic recovery. Back up the world before enabling taxes.

The original Cordon record lives in [zm_properties.script](gamedata/scripts/zm_properties.script). Edit the other sites in the [regional reviews](../../../tools/survey/review) and run `node tools/survey/catalog.mjs --write`. For rotated or connected rooms, `zones` limits the bounds to a union of rectangles. Each row gives center X, center Z, heading in degrees and the two half lengths. Each property needs a permanent unique ID, level name, display name, price in whole RU, doorway, outside position, inside entry, locker position and interior bounds. Coordinates use X, Y, Z. Choose clear points on the same level. Keep bounds disjoint and exclude public paths, occupied camps, quest areas and existing stashes. Avoid changing IDs or moving lockers in a live world. Version the package and set together, re-export and distribute the new manifest.

## Persistence and checks

The world server stores the owner digest, price, transaction receipt and balance at purchase in the RayLink world save. It omits this record from join snapshots. The active map receives only the allowed peer and avatar. A repeated purchase with the same receipt returns the original outcome. A debit and ownership change run in one synchronous callback. If a debit throws, the saved balance is compared with the current ledger. An ambiguous outcome keeps the property unavailable for review. There is no second economy or client-side save.

Run `node server/checks/zm_housing.mjs` from the repo root with the check dependencies installed. For a local geometry check, pass the directory containing extracted Cordon level.ai and level.cform to `node server/checks/housing-ground.mjs`. The tests cover Lua behavior and map data. Use the [live harness](../../../tools/property-live/README.md) to verify actual locker transfers, a clean restart and unauthorized approaches. Recovery from a crash during a transfer is separate from a clean restart.
