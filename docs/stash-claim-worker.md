# Private native stash claim worker trial

Run on Windows with Node 24, a compatible clean Anomaly Game directory, and a new destination outside the source. The same runtime and marshal support used by the [native custody control](custody-live.md) are required. The trial provisions its own disposable worker and SQLite world. It uses no TCP service or player game.

```powershell
node harness/native-stash-claim.mjs "E:/ZoneM/.local/Anomaly" "E:/ZoneM/.local/stash-claim-worker-01" --live
```

The runner projects and retires one tracked `itm_backpack` through the existing custody adapter, then places one stock `inv_backpack` through the existing stash worker. A distinct fixture-only operation materializes one stock `bandage` under that box and tags it with the matching ledger lot. The server-side read must see exactly that child before the claim starts. The production claim path has no seed permission.

The trial stops the first claim after native absence and one verified checkpoint. Both simulated claimant inventories must still be empty, the original ledger lot must still belong to the stash, and a competing claim must be refused. Retrying the same request observes the existing operation, verifies two distinct worker saves and commits the exact lot to the original claimant. The final cold worker reload must return the same empty box and the same ledger receipt. The report counts one retirement dispatch and one credit for the same lot ID. It preserves save stems and evidence in `stash-claim-live-report.json` beside the isolated SQLite database. The trial does not project the claimed bandage into a recipient game.

## Transport contract

- `stageStashClaimWorker` stages the standalone worker observer and the native claim controller under the provisioned worker's loose scripts. `openStashClaimWorker` verifies the physical mailbox and provides the `epoch`, `retire`, `observe`, and `snapshot` methods used by `openStashClaims`. Keep one channel and one operation at a time per worker. Close it before worker shutdown or replacement.
- A private flag binds the process to a world, level and channel epoch. Each command carries a fresh nonce and a complete `END` frame. A retire requires both exact committed SQLite authorization from `claims.authorization` and a byte-identical permit in the private mailbox. A permit is removed after the attempt, even on timeout. Keep that mailbox under the trusted worker owner's exclusive control.
- The transport verifies response epoch, nonce, action and full item proof before using it. A reply saying `pending` leaves the claim uncredited. After an exact retired proof, `snapshot` calls the worker's verified save publication path and checks the named native save and marshal sidecar in the manifest. The coordinator checks a second distinct generation and observes the same native proof again before committing ownership.
- An ambiguous release receives observation on the same worker epoch. Retire is never resent by recovery. A replaced epoch or missing native binding keeps the reservation fenced. The fixture seeds only one bandage and performs no cleanup that would recreate an uncertain source, refund a lot, or mark an unverified claim successful.

## Reference decisions and verification

- **CoP PvP `39c7348`.** `xrServer_process_event_reject.cpp::Process_event_reject` checks the source's children and exact server parent, detaches the item, and broadcasts the authoritative event. `InventoryBox.cpp::OnEvent` mirrors the change into the box and menu. The private worker likewise verifies the named box and child, with save evidence for ZoneM's separate persistent processes. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_possession.cpp::host_transfer_item` resolves the server entity and reads `ID_Parent` because the live object's parent may update a frame later. `xrr_rpc_npc_trade.cpp::xrr_handle_container_intent` routes a Take through the host and returns facts to the claimant. ZoneM checks the worker's ALife, online and box views before a separate ledger credit. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `alife_simulator_script.cpp::CALifeSimulator__release` immediately removes offline entities and queues `GE_DESTROY` for online entities. `InventoryBox.cpp::OnEvent` clears the live child's parent, while `CScriptGameObject::IterateInventoryBox` exposes the remaining membership. The observer checks these distinct views on a later tick. The existing `dedicated/worker.mjs` snapshot path verifies native and companion files before publishing its manifest. [Pinned references](references.md)

```powershell
node --test test/stash-claim-worker.test.mjs test/stash-claim.test.mjs test/stash-world.test.mjs test/stash-custody.test.mjs
```

The focused tests run the Lua command envelope and native claim controller with simulated engine bindings. They check stale replies, missing authorization, checkpoint gating, exact proof, timeout cleanup, and retry semantics. The standalone Windows trial passed all five native checks. One backpack was spent to place a stash with one stock bandage. After removal and one save, both simulated claimants remained uncredited. An observation-only retry verified two saves and credited the same lot once. A cold worker retained the empty box and the original ledger credit. Recipient delivery and the default server path remain separate. Recheck the pinned implementations before that run. [ZoneM workflow](../AGENTS.md)
