# Back up and restore a sealed managed receipt world

Stop the managed dedicated server cleanly before backing up. The managed receipt option must be enabled and Cordon must have a sealed shutdown generation. The operator supplies a separate closed stock Game and a new private output directory for restore. The same verified Anomaly and Monolith build is required to use the restored saves.

```powershell
node backup.mjs backup --with-managed-receipts E:/Private/receipt-bundle
node backup.mjs restore --with-managed-receipts E:/Private/receipt-bundle E:/Private/receipt-restored E:/Private/ClosedGame
```

The ordinary backup, restore and `--with-worker-saves` paths refuse recognized managed receipt state. Bundled world snapshots carry a marker so an individually copied SQLite file cannot be fed to ordinary restore. The managed backup takes every configured worker lock and holds exclusive SQLite locks across all three copies. It refuses an existing worker lock, an unsealed or mismatched worker, a receipt from another epoch, or an unresolved claim without a definitive retained result. A configured worker that has never opened can be included as an unused map if it has no appdata.

The bundle contains standalone world, native receipt and boot SQLite databases with the same world ID. Each sealed worker has its original save manifest bytes, current save pair, any previous generation listed by the manifest, and the level, epoch, shutdown request and Marshal acknowledgement. It retains the exact command and result for each unresolved-but-definitive claim. The validator checks the original character, sequence, item, receipt identity, and world credit if one already exists. The receipt is left for the existing guarded startup path to settle. No native command runs during backup or restore.

Restore verifies hashes and identity before recording completion. It provisions fresh workers from the supplied Game and rebinds the boot database to their new canonical directories. The native manifest and shutdown proof stay byte-for-byte intact. The result contains `world.sqlite`, the two adjacent receipt databases, `workers`, and `managed-receipts-restored.json`. It contains no account files, credentials or server configuration. For a disposable server configured at that restored root, use `database=world.sqlite`, `nativeLootReceipts=true`, `persistSimulation=true`, `persistCharacters=true`, and `simulationGame=workers/l01_escape`. Configure other restored levels and their stock geometry and portal settings as applicable. Keep the original world and the restored copy separate, with one authoritative instance when using the restored data.

The bundle carries the clean shutdown evidence that the existing runtime requires. It cannot recover a worker whose clean shutdown seal was lost. Native item depletion and the three SQLite files still have separate commit boundaries during live operation. This command validates the quiescent generation after shutdown.

## Registered squads

For a world with `squadTracking=true`, backup requires exactly one stable squad-world binding per sealed worker. It verifies the source directory's device, inode and birth time against the SQLite binding under the worker lock. The native `squad-epoch.txt` must match the sealed receipt epoch and is hashed with the shutdown evidence. Every registered squad must belong to one of the verified level-and-world pairs. Missing or extra bindings, mismatched owners and in-flight squad transfer leases block the bundle.

Restore compares the recorded bindings with the copied SQLite rows before provisioning. It changes the directory identity in the restored `squad_workers` row to the freshly provisioned directory and preserves its level and stable world ID. Squad registrations, ownership revisions, member records and recorded deaths remain in the same restored world database. When `managed-receipts-restored.json` reports `squadTracking: true`, keep `squadTracking=true` in the restored server configuration. The backup validates the saved generation and directory binding. It does not examine live native squad behavior or merge a squad into a different world.

### Common-seed catalogues

A stored `squad_seed_fence` catalogue is part of the copied world SQLite file. The directory rebind leaves the catalogue and its stable world IDs intact, including verified retired branches that have no bundled worker directory. Start the restored story world with squad tracking enabled and omit seed input. The existing startup validation checks that every catalogue branch still resolves and that each cohort matches the current authority. In the two-worker fixture, the ordinary publication gate suppressed a reminted untagged clone of a known seed slot and accepted the tagged member only from the restored owner. Ordinary native rows remained visible. The adoption fixture also retained the old retired slot fence and the receiver's recorded casualty.

The world SQLite checksum detects removal or alteration of the catalogue after the bundle was written. The standalone backup and restore commands do not independently validate the catalogue's semantics against squad authority. An already inconsistent source can therefore produce a checksummed bundle that fails managed story startup. The private trial harness checks the catalogue on both stopped worlds and rejects a malformed or unbound seed before using the restored worker. [Stored seed format](squad-seed-store.md) · [Trial verification](managed-receipt-backup-live.md)

The catalogue follow-up passed all 25 focused tests with fixtures only.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/managed-receipt-backup.test.mjs test/managed-receipt-backup-live.test.mjs test/managed-squad-checkpoint-backup.test.mjs test/squad-seed-store.test.mjs
```

## Reference decisions and verification

- CoP PvP commits ownership before sending the event. Its separate ALife save loader re-registers saved native IDs inside the restored registry, and its match migration function is a stub. ZoneM keeps the saved worker and its existing authoritative world together when updating the directory binding. [Ownership event](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp) · [ALife loader](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L104-L124) · [Migration](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp)
- xrRazom writes the peer database alongside the named host save, restores reservations against the loaded ALife generator and claims the group ID before linking peer squad members. ZoneM likewise verifies the saved generation and the authority mapping before making the restored directory usable. [Save and restore hooks](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998-L1041) · [Squad binding](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L169-L200)
- Pinned Monolith restores the saved ID registry and registers its objects before assigning gameplay ownership. The bundle preserves the native and Marshal files and the exact seal. It does not infer depletion from a previous save. [Monolith load order](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L142-L162)

All 18 focused tests passed with `node --test test/managed-receipt-backup.test.mjs test/managed-receipt-runtime.test.mjs test/receipt-recovery.test.mjs test/squad-reconcile.test.mjs`. The restore tests reopen the managed runtime in a fresh destination, settle the retained claim to the same character, and verify that the normal squad authority lookup returns the original stable world for the new directory. The suite also checks pending squad transfers, missing or divergent bindings, unmatched owners, stale squad epochs, existing locks, corrupt proof and the ordinary command guard. No game or listener was launched. Recheck the pinned snapshots for each follow-up. [Repository workflow](../AGENTS.md) · [Pinned references](references.md)

The packaged `backup.mjs` already rewrites its source imports. These changes use the same entry point and need no package changes.
