# Managed backup after squad checkpoint adoption

Managed receipt backup and restore accept a settled squad checkpoint adoption. Every active squad world must still match a sealed worker. The bundle retains retired worker identities, reservations that completed, adoption records, roster revisions and death history in SQLite. Restore rebinds the active worlds to fresh worker directories and preserves the original directory identities of retired worlds. The bundle format remains version 2. [Existing managed backup commands](managed-receipt-backup.md) · [Whole-world adoption](squad-world-checkpoint.md)

An unmatched reservation, an incomplete adoption record, an active transfer lease or a configured retired worker blocks backup. Restore also rejects these states in the copied database and rejects worker locks or checkpoint seals found in the input bundle. A destination that still carries the verified-cold adoption epoch must have the exact recorded native and Marshal generation. After a subsequent authorized managed boot, the current managed shutdown seal and the stable directory binding establish the worker's saved generation. The historical adoption generation stays in SQLite.

The validator reads adoption state from the world database and checks the source and destination chain, reservation correspondence and completed roster evidence. An adopted squad's recorded deaths must remain in its current death history. Each current squad owner must match a sealed active worker. Completed migrations can leave historical rows for levels that are no longer configured. A retired worker directory may still contain its controller seal and native files, which stay with that directory. If a required active level lacks a sealed worker or managed receipts still bind a retired directory, the backup fails and leaves those entries available for reconciliation.

## Reference comparison

- **CoP PvP `39c7348`.** `xrServer::Process_event_ownership` changes the parent before broadcasting the event. The ALife loader calls `PerformIDgen` for the saved objects and then loads its registry. This gives one match or loaded world a consistent identity. ZoneM extends that identity boundary with the existing SQLite authority and worker-directory binding. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_squad_rows.cpp` claims a host squad ID before linking peer members. `xrr_on_alife_save` snapshots the peer database by the save name, and `xrr_on_alife_ids_restored` rebinds data for the replaced generator. Its host keeps the native registry and peer state paired. ZoneM validates the shutdown save pair and the already committed controller adoption before rebinding an independently provisioned directory. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CALifeStorageManager::save` writes the objects and registries into the same native generation. The loader keeps the saved IDs before registry restoration. The managed command copies the `.scop` and `.scoc` pair and relies on the recorded controller evidence across workers. It does not perform native migration or resolve a pending checkpoint. [Pinned references](references.md)

## Focused verification

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/managed-squad-checkpoint-backup.test.mjs test/managed-receipt-backup.test.mjs test/backup.test.mjs test/squad-world-checkpoint.test.mjs
```

The new fixtures use the real SQLite adoption and managed receipt shutdown API with small test save artifacts. They cover a cohort with a recorded casualty, historical identity preservation, cold-generation mismatch, incomplete history, an unresolved reservation after a cold seal is removed, a retired configured worker, a copied checkpoint seal, a later managed boot and the pre-adoption bundle schema. Native checkpoint ancestry and ALife outcomes come from the trusted adoption controller. No games or live services are needed for these tests. Recheck the pinned references on follow-up and keep private world files outside Git. [Development workflow](../AGENTS.md)
