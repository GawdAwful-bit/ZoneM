# Crash recovery for authorized stock food use

The 14-food [native run](consume-live.md#hidden-online-run-for-all-14-foods) verified outage and cold recovery after stock use settled. The restart regression covers earlier boundaries in the production single-use food path. It starts a Node child with a disposable WAL database and real `openWorld` and `liveInventory`. It terminates the process at the offer, inside the debit transaction, or after commit before the approval reaches the client. A new connection opens the same file. The test drives the same gear call order as the server with supplied native counts. It starts no game or network listener.

## Recovery boundaries

| Interruption | Observed behavior after reopening SQLite |
| --- | --- |
| Offer issued, debit unstarted | The offer was in memory. The previous token is denied and both sausages remain available. The game can obtain a new token. |
| Stock debit written, approval receipt insert interrupted | Both writes roll back. The test exits from a SQLite trigger on the actual receipt insert, after the provisional debit. |
| Approval committed, reply lost, same native run resumes | The original token returns the committed approval with no second debit. Replaying the token while the old count persists suppresses new offers until the count settles. The other character and a fresh run cannot replay the token. |
| Native job already settled and its lower count is reported first | The new session tracks the remaining unit and keeps one debit. |
| Debit committed and native process lost | A fresh run restores only the one approved remaining unit. The old token is fenced by the old run. If the game crashed before applying the stock effect, the durable debit remains. The receipt records approval and carries no durable native callback acknowledgment. |

The launcher assigns a new run to each game launch and the bridge keeps that run through socket retries. The server's run-scoped projection assumes a new run starts with fresh native inventory. Reattaching a new run to a surviving actor with the old inventory would make the remaining stock eligible for projection again. The ordinary connection retry preserves the original run. Orphaned game process recovery is outside these tests. [Launcher run creation](../launcher/controller.mjs#L415-L420) · [Projection and approval](../src/persistence.mjs#L283-L414)

## Prevent a second debit on delayed removal

Before the fix, the new regression reproduced a second debit. The Lua `native_food.step` clears the pending token when it dispatches `actor:eat`. The native inventory sampler counts each carried food object until native removal. If the next server connection sees the old count of two before the item leaves the bag and the pending token is already gone, `liveInventory.observe` previously accepted that surplus as its starting count. When the next sample reports one, it treated the fall as new depletion. The observed result was two units spent and two request rows after one approved use. The regression supplies this frame order to the production gear API. The prior live outage trial did not observe this ordering. [Lua dispatch](../client/gamedata/scripts/zonem.script#L1882-L1895) · [Native count](../client/gamedata/scripts/zonem.script#L429-L447) · [Server observation](../src/persistence.mjs#L377-L398)

The server now invalidates pending offers and skips any count above the owned balance for these single-use foods. Once the count matches, the server can offer the remaining item. The required regression verifies one debit, denial of a stale offer, and a separate successful use of the second item. A durable callback receipt and explicit native object reconciliation would be needed to distinguish an applied effect from an approval lost with the game. Counts alone cannot justify a refund. The production Lua and ledger integration are outside this change. [Server scene order](../src/server.mjs#L516-L545)

## Reference decisions

- CoP PvP routes `GEG_PLAYER_ITEM_EAT` to the client actor. `CInventory::Eat` checks native parent and inventory, calls `UseBy` and marks the empty item for removal. The match code has no durable allowance for a later restart. ZoneM still uses the native ownership and effect path, and verifies the separate durable decision. [CoP event forwarding](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L300-L306) · [CoP inventory](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Inventory.cpp#L1036-L1068)
- xrRazom emits `XRR_INV_RM_CONSUMED` after the eatable becomes empty. The host resolves the sender's avatar and removes its tracked peer inventory row. `XrrPeerDb::save` persists peer inventory in the host save sidecar. ZoneM authorizes before native use and commits to a separate SQLite boundary, so it must account for the window between decision and native removal. [xrRazom consumed intent](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_item_intent_send.cpp#L246-L256) · [xrRazom host removal](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L830-L854) · [xrRazom save](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_db.cpp#L276)
- Pinned Monolith applies stock influences and decreases uses before `CInventory::Eat` invokes the actor callback and marks an empty item for removal. That order makes the callback and physical inventory observation separate. The restart test supplies observations at that boundary and leaves native gameplay unchanged. [Monolith stock influence and use count](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/eatable_item.cpp#L123-L170) · [Monolith callback and empty-item cleanup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Inventory.cpp#L1133-L1172)

~~~powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test test/food-recovery.test.mjs test/native-use.test.mjs test/depletion.test.mjs
~~~
