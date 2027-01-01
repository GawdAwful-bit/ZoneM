# Player businesses

Choose **business** or **community** when preparing the b102 dedicated layout. Back up the world and start with a disposable copy. The launcher resolves the shared **zm_estate** dependency. See [server settings](../zm_estate/README.md) for NPC commissions and property taxes.

See the [location guide](../../SITES.md) for all 12 businesses. The ten additional stalls use the same controls, owner stocking and hire terms as East Yard. Each has its own staff post and customer approach.

| Rostok site | Cost | How to start | Coverage |
| --- | ---: | --- | --- |
| 100 Rads | 50,000 RU | Ask Barkeep about the business and close dialogue, or press **F7** at the bar. | Barkeep covers the counter while the owner is away, including offline. |
| East Yard | 25,000 RU | Press **F7** near X 170, Z 83 and name the stall. | Optional hired clerk. Without one, the owner must serve. |

Review the price, tax and clerk terms and confirm. Names accept 2–32 English letters, digits, spaces and simple punctuation. Start with a letter or digit.

## Hiring at a player-founded business

Open your counter with **F7**, check the displayed commission and choose **Hire clerk**. Existing stalls start without a hire. The clerk takes over when you leave the staff area, including when you disconnect. There is no upfront charge. Both hired workers and Barkeep use the server's `npc_commission_percent`. Your sales while serving remain commission-free.

When serving, stay close while the clerk clears the post. If the entrance is blocked, the handoff expires after six seconds. Refresh after stocking an item. The server waits for RayLink to confirm removal before offering the item for sale.

The job persists across restarts. When the map is active, customers can buy once the worker is at the counter. Use **Refresh** if the window opened while the clerk was arriving. **Dismiss clerk** ends coverage and leaves stock and earnings intact. Repossession ends the hire. A new owner chooses their own staffing.

The hired worker uses a dedicated NPC section and a fixed, protected service post. Keep the module installed in worlds containing this NPC, or restore a backup taken before enabling it.

## Working the counter

* The owner supplies all goods. Select an item with the arrows, enter a whole RU price and choose **Stock one**. This moves one full item from your inventory. **Set price** changes the whole shelf. **Take one** returns an unsold item.
* The first catalogue covers beer, energy drinks, water, bread, sausage, canned food and canned meat. Only full single-use items are accepted. A sold-out shop stays empty until the owner restocks.
* Choose **Serve at counter** or walk behind it. The map server asks RayLink to take the existing clerk off duty once conversations finish. Leaving the work area or disconnecting releases the clerk. The mod never deletes Barkeep or his quests.
* Customers use **F7** and **Buy one**. Sales require a customer. No income accrues just from time passing. At a player-owned bar the ordinary generated trader inventory is unavailable. Use **Refresh** if the stock changed.
* **Withdraw sales** moves the entire net balance to the owner's wallet. Clerk sales deduct the server's percentage, rounded down per item. Personal sales pay the full price. The owner's panel shows the current percentage and total paid in commissions.

The dedicated world stores ownership by RayLink identity, stock, prices, unclaimed RU and clerk earnings. The clerk's share stays in the business accounts as a deduction. It does not change the stock trader's personal wallet. When a deed expires the next buyer starts with an empty business. The former owner's remaining goods and proceeds are queued for return to that identity on connection. Ambiguous transfers stop for operator review.

## Extending and verifying

Edit the [regional reviews](../../../tools/survey/review) for the additional stalls and run `node tools/survey/catalog.mjs --write` to rebuild their sites and worker jobs. For the original Rostok locations edit [sites](gamedata/scripts/zm_sites.script) and [goods](gamedata/scripts/zm_catalog.script) in the source package, version it and re-export. Keep IDs and existing goods stable for saved worlds. Resident clerk recall requires a dedicated single-member squad. Each hireable site needs a unique [worker section](gamedata/configs/mod_system_zm_business.ltx) and a [station](gamedata/configs/scripts/zm_east_yard_clerk.ltx) within its staff area. Check counter heights, player clearance and NPC jobs against the map.

Run `node server/checks/zm_business.mjs`, `node server/checks/zm_counter.mjs` and `node server/checks/zm_clerk.mjs` from the repository. The optional [map check](../../../server/checks/business-ground.mjs) uses local extracted data. A shop can sell through its clerk only while the map reports the worker alive and at the counter. The report expires after five seconds. The resident Barkeep must physically return from recall. An unoccupied station can recover a displaced hired clerk. The [live harness](../../../tools/property-live/README.md) checks shifts across the game clock. Verify the dialogue, counter, clerk transitions, physical transfers and restart in an actual disposable game before enabling this on an established world.
