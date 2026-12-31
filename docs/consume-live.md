# Stock consumable across a paired reconnect

Run from the ZoneM checkout on Windows with Node 24 or newer and two matching, idle, disposable playtest launcher installations. Use a new report directory outside both launchers. Each launcher must start without a `Game/appdata/zonem` directory.

```powershell
node harness/consume-live.mjs --alpha "E:/ZoneM/.local/DisposableAlpha" --bravo "E:/ZoneM/.local/DisposableBravo" --root "E:/ZoneM/.local/consume-live-01" --live
```

The runner uses the existing launcher backend and native bridge for both processes and a private TLS playtest server on loopback. No separate dedicated installation or native population worker is needed. Both games start in Cordon. Leave their controls idle until the run completes. This scenario is separate from the existing medkit-dose and transfer-crash coverage. [Native medkit doses](medical.md) · [Transfer recovery](transfer-recovery.md)

## What the run checks

1. Alpha and Bravo start with zero native bread and independently authenticate. The disposable server grants Alpha one stock `bread` lot through the normal receipt and gear restoration path. The test requires the ledger owner, acknowledged receipt, projection run, and one exact native loaf with matching ALife and actor parentage. Bravo must have zero.
2. The runner cuts Alpha's loopback proxy while leaving Bravo's direct connection online. Only after the server observes Alpha leave does the trusted harness authorize one SQLite depletion operation. It checks the exact projected lot and commits the spend through the normal depletion API. Replay of that request must return the existing receipt.
3. After the debit, the private test command invokes Monolith's stock `actor:eat(item)` for the identified loaf on the disconnected native actor. This is the engine operation also used by the stock inventory. The test waits for the exact `actor_on_item_use` callback, then for the loaf to disappear from native inventory, online lookup and ALife. The native report is evidence that the authorized gameplay action executed. It cannot issue a grant or authorize a spend.
4. Alpha reconnects in the same game process with the same world and character. Neither actor receives another loaf and Bravo remains in its original session. The runner then quits Alpha cleanly and relaunches it through the existing fresh-game launcher path. Both actors still have zero bread. SQLite must contain the one original receipt, one projection record and one consumed unit of the original lot, with nothing transferred to Bravo.

The script only operates with the disposable mailbox's `test.flag`. The `use` command additionally requires the bridge's reconnect state and the exact object fingerprint. It can invoke stock use once per game process. Tests run the engine-facing method programmatically and do not exercise inventory button input or the animation layer.

Read `consume-live-report.json` in the output directory for the native item identity, checkpointed spend, use readback, character IDs and process IDs. The output retains the disposable SQLite database. Temporary invites, the probe scripts and the flags are removed after launcher exit. The launcher game directories retain their normal runtime artifacts. Use fresh disposable directories for another run.

A native-use failure after the trusted debit is a failed control run. The disposable ledger deliberately retains that committed debit for diagnosis. The harness does not compensate, grant a second item, or represent this arrangement as production-grade validation of offline peer actions. This test checks restoration of a preauthorized server spend. The gameplay server still needs an authoritative per-player native consumption path before it can independently accept arbitrary consumable use.

## Reference decisions

- **CoP PvP `39c7348`.** `xrServer_process_event.cpp` routes `GEG_PLAYER_ITEM_EAT` to the server client. `Actor_Events.cpp::CActor::OnEvent` resolves the item, and `Inventory.cpp::CInventory::Eat` checks its inventory and native parent before `UseBy`. An empty item is marked for manual removal. The match path contains no durable consumable receipt or cold restore. The control keeps the existing-item and owner checks and uses the world ledger for the paid result.
- **xrRazom `8fe4b7a`.** `xrr_item_intent_send.cpp` recognizes an empty eatable leaving peer inventory and sends `XRR_INV_RM_CONSUMED`. `xrr_rpc_player_sync.cpp::xrr_handle_inv_item_op` resolves the sender's avatar, attempts to destroy its held entity, and removes the peer inventory row. `xrr_peer_db.cpp::XrrPeerDb::save` persists inventory in the save sidecar. ZoneM's independent client processes use the server-owned SQLite receipt here. The test's native readback does not replace that authority.
- **Pinned Monolith `5bfd2f8`.** `CScriptGameObject::eat` calls the real `CInventory::Eat`. `CEatableItem::UseBy` applies stock influence and decrements remaining uses. The stock `bread` section inherits the food booster, and the engine defaults it to one use. The stock binder emits `actor_on_item_use` with the used object. The probe observes the subsequent inventory and object state alongside that callback. [Pinned references](references.md)

## Focused verification

```powershell
node --test test/consume-live.test.mjs test/depletion.test.mjs test/transfer-recovery.test.mjs
```

Tests cover exact receipt validation, denial before projection or while online, single-spend replay, stale or wrong native identity, the stock Lua callback contract with delayed absence, and the paired sequence with simulated launchers and real SQLite. A live private run passed all five checks on two Windows DX11 clients with a 26-second interruption. Alpha received one item while Bravo retained zero. A single approved SQLite debit preceded the native callback. Retrying the same request returned its receipt. The original Alpha game reconnected and then a new Alpha process joined. Both times the item was absent from both inventories and the final ledger showed exactly one spend. This establishes a preauthorized fixture transaction. Player-originated stock use still needs an authenticated production path.

Add `--background SERVER_PACKAGE` to launch the disposable games under the Windows sibling monitor used in the [paired tests](playtest.md#background-paired-tests).

Recheck both references, pinned Monolith and the current production path under [AGENTS.md](../AGENTS.md) on each follow-up. Record real-client evidence and limits in the roadmap or its linked notes. Keep game data, private credentials and SQLite state outside Git and retain upstream notices if reusing code or assets.
