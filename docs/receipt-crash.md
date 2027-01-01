# Managed receipt crash trial

Run the crash harness from the repository. It uses one disposable Node child at a time and creates the SQLite files and synthetic worker files under the system temp directory. On the Windows development host, set `TEMP` and `TMP` to the existing data-volume temp directory first.

```powershell
$env:TEMP = $env:TMP = (New-Item -ItemType Directory -Force .local/receipt-temp).FullName
node --test --test-concurrency=1 test/receipt-crash.test.mjs
node harness/receipt-crash.mjs
node harness/receipt-crash.mjs world-commit-before-retirement shutdown-save-sealed
```

The CLI emits one JSON record per phase. A failing assertion exits with status `1`. The compatibility diagnostic exits with status `2` if the synthetic unbound reply gets through. Within each record, `journalAfterCrash` and `journalAfterRestart` are the receipt's confirmation state, with `null` indicating no outstanding intent. `savedState` comes from the verified checkpoint. `stateAtCrash` is the synthetic worker's live state at the barrier.

The child uses `startWorker`, `openManagedReceiptRuntime`, the receipt journal, and `world.confirmLoot` with three real SQLite databases. The only native launch substitution is an in-process stand-in for `spawn` that emits child lifecycle events and writes synthetic `.scop` and `.scoc` artifacts on shutdown. It starts with an available item, commits and seals an initial generation, and opens another authorized epoch. The harness writes exact protocol mailboxes at the selected boundary. The parent waits for a committed barrier file, sends `SIGKILL` to its own child, and waits for exit before opening SQLite or testing the worker again. At the world-commit barrier the child is blocked inside the real journal transaction, after the separate world transaction returns and before the journal can delete the receipt.

The parent verifies that any stale lock first blocks startup. It removes that fixture lock only after its own child is reaped. The simulated worker lived in the same Node process, so there is no surviving native owner. The parent then attempts two restarts through the real worker adapter and managed receipt hooks. It verifies the checkpoint and mailbox bytes across refused boots, the journal cursor, the original claimant's pending grant and ammo, and the second character's unchanged grant and ammo state. The trial uses no game installations, listeners, or player credentials.

## Observed outcomes

| Crash boundary | Result after restart |
| --- | --- |
| Reserved, published with no attempt, attempt marker with no result, attempted `none`, or wrong token on a rejection | Unconfirmed receipt retained. Startup remains fenced and no credit appears. |
| Exact rejection before release | Intent retires with its sequence reserved. Startup remains fenced and no credit appears. |
| Complete positive in the mailbox, or confirmed receipt before world credit | Confirmed intent retained. The old save is fenced and no credit appears. |
| World credit committed before journal retirement | Original character has exactly one grant and seven extra rounds. The confirmed receipt survives and the old save stays fenced. |
| Receipt retired after world credit | One grant and seven extra rounds survive without an outstanding receipt. The old save stays fenced. |
| Clean native save with no managed seal | The verified newer synthetic checkpoint contains the depletion, and the confirmed receipt is retained. Startup still requires the missing seal. |
| Clean native save with a managed seal and bound positive | The managed path credits the original character once, starts from the verified consumed checkpoint, and another sealed restart leaves the credit unchanged. |

An attempted release without definitive evidence can leave the run unavailable. An old checkpoint can still present a consumed item, including after the grant has already committed and its intent has retired. The managed boot fence prevented that replay in every unsealed fixture. A complete but unsealed shutdown generation also needs reconciliation. Avoid interpreting the durable intent or the absence of a grant as permission to replay the command. See [managed receipts](managed-receipts.md) and [coordinated backup and restore](managed-receipt-backup.md).

## Rejecting unbound results

The first run of `sealed-unbound-positive` exposed a mismatch. A simulated older one-line item reply matched the sequence and item in a bound claim. The original startup code accepted it and credited the player while the checkpoint retained the same item. Current workers normally write both lines. This injected case isolates the compatibility risk.

Live settlement, startup and backups now require the exact published `receipt-v1` command and the result's worker epoch, target and item token. The journal also checks that binding before confirming an item. Both restart attempts with the one-line result now preserve the evidence and block spawn with zero credits. The sealed control still credits the original character exactly once.

Journal version 2 records that outstanding confirmations passed these checks. Opening a version 1 journal with no outstanding confirmations upgrades it in a transaction. Pending commands still need bound replies. Any version 1 journal with a retained confirmation needs operator reconciliation against the original worker and character records before upgrade. Automatic migration and managed backup refuse that case because the older database lacks proof of how those rows were confirmed. Preserve the complete original data set. The change does not audit historical credits that already left the journal.

## Reference decisions and evidence

- Original CoP PvP routes `GE_OWNERSHIP_TAKE` from `xrServer_process_event.cpp` to `Process_event_ownership`. The server validates sender and ownership, reparents in the live registry, and broadcasts. `CActor::OnEvent` in `Actor_Events.cpp` handles the client's accepted item. An accepted event and the server's parent update live in the same match lifecycle. ZoneM needs a persistent record of the original recipient and exact native outcome across a process boundary. [Pinned sources](references.md)
- In xrRazom, `host_transfer_item` in `src/xrGame/xrRazom/sync/xrr_possession.cpp` reads the server entity's `ID_Parent` ahead of client propagation, updates `XrrPeerDb` on avatar transfers, and retains item identity. `xrr_on_alife_save` in `src/xrGame/xrRazom/net/xrr_net_level_change.cpp` writes that peer state by native save name. ZoneM independently commits the journal, the world credit, and the worker save. The trial compares those boundaries and requires the managed shutdown seal before accepting recovery. [Pinned sources](references.md)
- In pinned Monolith, `CALifeSimulator__release` in `src/xrGame/alife_simulator_script.cpp` releases an offline object directly and sends `GE_DESTROY` for an online one. `CALifeStorageManager::save` serializes the current object and world registries in `src/xrGame/alife_storage_manager.cpp`. The ZoneM worker writes its `attempt-v1` marker before Lua enters `body_release`. That marker proves entry into the attempt path, while the saved registry and final reply carry separate evidence. [Pinned sources](references.md) · [ZoneM receipt protocol](receipt-journal.md)

All 41 focused checks passed, including all 13 crash cases, migration, managed backup, startup, live settlement and journal replay. This verifies controller process death, real SQLite recovery and startup fencing with simulated native state. Native engine termination, Lua and OS write durability, and power loss remain outside this trial's evidence. Recheck the pinned implementations on any follow-up. [Repository workflow](../AGENTS.md)

### Native control after the binding change

The [managed receipt trial](managed-receipts.md) passed on January 1 with the new journal, one stock Cordon worker and two authenticated TLS controllers. Run `node harness/lethal-live.mjs --live --source STOPPED_WORKER --root NEW_DIRECTORY --geometry CORDON_LEVEL --spawn STOCK_ALL_SPAWN --receipts`. The two lethal burst shots were sent 0.112 ms apart and admitted 1.120 ms apart. Alpha received one `stalker_patch`. The restarted worker loaded the original corpse and both stale claims failed. There was one SQLite grant across two sealed worker generations. The native control tests ordinary bound results and clean restart. The injected one-line reply and hard process exits above use simulated checkpoints.
