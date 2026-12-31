# Transfer and consumption recovery

Run the [crash regression](../test/transfer-recovery.test.mjs) with Node.js 24.

```powershell
node --test test/transfer-recovery.test.mjs
```

The harness uses a disposable SQLite WAL world and the same inventory, loot and loadout APIs as ZoneM. An IPC message marks the database boundary, then the test terminates only its fixture writer with `SIGKILL`. Before-commit cases keep an outer transaction open after the production API returns. After-commit cases kill the writer before any gameplay response could be delivered. The tests reopen the database to verify persisted state.

| Scenario | Observed result |
| --- | --- |
| Two contenders for one FMJ ground drop | While Alpha holds the write lock, Bravo gets SQLite busy and a separate reader still sees the drop and Alpha’s original reserve. After Alpha’s writer is killed, Bravo can claim the drop. A second kill after commit preserves Bravo’s single credit and rejects both pickup retries. The sum of the three characters’ reserves returns to its starting value. |
| Ledger pickup followed by direct transfer | The stale competing claim fails. A kill before the transfer commits leaves the item with the pickup winner. After the transfer commits, the same request replays its original result and a changed recipient conflicts. The older pickup receipt retains its historical revision while current ownership has exactly one recipient. |
| Confirmed loot and partial consumption | The receipt stays with its original claimant through process loss and acknowledgement. A rival cannot receive or acknowledge it. An interrupted spend leaves all 12 rounds available. A committed three-round spend replays once and restores nine rounds as one full box and one partial box. The live inventory observation path commits a further one-round decrease, and repeating the restored eight-round observation spends nothing further. |

The three crash regressions and 31 existing inventory, loot, ground, loadout, depletion and receipt-journal checks passed. The tested transaction paths needed no production changes.

## Reference decisions

- Original CoP PvP validates the sender and destination, rejects an already parented item, then migrates and reparents it before broadcasting. `CActor::OnEvent` applies the ownership event and calls `CInventory::Eat` on item use. The inventory checks the native parent before `UseBy`. `OnCL_Disconnected` migrates or destroys live entities. These paths manage an active match and contain no request receipt to replay after the process exits. ZoneM preserves the authority-before-delivery ordering by committing the item and receipt before reporting success. [Server ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp), [actor events](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor_Events.cpp), [disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_CL_disconnect.cpp)
- xrRazom’s `host_transfer_item` reads the server parent and updates the avatar inventory records during the transfer, before a peer removal echo can arrive. The peer inventory `REMOVE` path applies the sender’s removal to that peer’s stored inventory. `xrr_consume_party_section` releases claimed items and removes their records immediately. Disconnect preserves the peer record, and `XrrPeerDb::save` serializes inventory to the save sidecar. ZoneM’s independently launched actors and native worker instead use committed SQLite ownership and consumption records, with delivery scoped to the stored character ID. [Host transfer and consume](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_possession.cpp), [inventory RPC](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp), [peer save](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_db.cpp)
- Pinned Monolith retains server-side parent checks and broadcast. Its `CInventory::Eat` requires the item’s native parent and inventory to match before applying `UseBy`. This remains the local gameplay operation. ZoneM already observes accepted changes and records depletion in its separate world database. The test reuses those APIs and creates no new gameplay mechanic. [Monolith ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_event_ownership.cpp), [Monolith inventory](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Inventory.cpp), [ZoneM projection](../src/persistence.mjs)

## Remaining coverage

This validates database recovery and replay for the tested API paths. Native actor damage and inventory callbacks, live transport, and an actual worker removal before a recoverable reply still need their own runs. The [receipt journal notes](receipt-journal.md) describe the boundary between native removal and database credit, including worker loss and save coordination. Broader synchronization for equipment, camps and stashes remains outside this regression.

For follow-ups, recheck the pinned implementations using the [reference guide](references.md), run the relevant regression and record runtime evidence before updating the roadmap.
