# Replay the archived two-squad seed through publication

`harness/squad-seed-replay.mjs` reads the closed `.local/cohort330` run, reconstructs the complete six-member slot catalogue, and exercises the integrated `openStoryWorld` publication path using a disposable SQLite copy. It starts no game and makes no changes to the archive. Use a fresh output directory under `.local` whose parent exists.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/squad-seed-replay.mjs --source .local/cohort330 --work .local/squad-seed-replay-next
```

The archive must contain the completed native cohort report, the original closed SQLite file with no WAL, SHM, or rollback journal, the original worker directories and boot markers, and the retained save pairs. The probe checks native IDs, names, sections, commanders, life state, the common-root observations and advancing receiver observations. It cross-checks the original rosters against the last retained casualty and auxiliary inventory mailbox for each role. It recomputes the original member tag derivations and adoption evidence digests, checks the retired lock and directory bindings, and verifies all six retained native and Marshal save-pair copies. Only the three directory keys in the copied SQLite authority are rebound to the new inert directories. The source report and DB hashes are compared again after replay. [Native cohort run](squad-cohort-live.md) · [Common-seed store](squad-seed-store.md)

## Recorded outcome

The original catalogue has one Darkscape squad and one Rostok squad. Its native evidence includes one detached primary commander, the two original survivors and their successor commander, the intact three-member squad, and the final authority revisions `3` and `2`. The retired Cordon, independent Garbage, and adopted Garbage snapshots contain 41, 40, and 40 legacy population rows respectively. They contain zero rows for the six indexed slots and no managed `squad-v1` claims for those members. The catalogue uses the original native slots and stock sections, with lifetime keys omitted because the archive supplies no verified `zonem_entity` keys for those six seed members.

The calls to `openStoryWorld` use the copied native-derived roster and authority state. The replay constructs all tracked population rows, including their positions, lifetime keys, claims, and apparent visibility. Each role contributes an unrelated ordinary NPC row from its archived mailbox as a control. The harness supplies its missing-claim marker and target for the replay. The legacy rows provide stock control data without certifying how the managed exporter would classify them.

| Constructed case | Tracked rows admitted before installation | Tracked rows admitted both after installation and after reopen |
| --- | ---: | ---: |
| Retired source, canonical or missing claim |  | 0 |
| Independent branch, missing claim | 6 | 0 |
| Independent branch, canonical or alternate enrollment claim |  | 0 |
| Receiver, missing claim |  | 0 |
| Receiver, canonical claim |  | 6, including the detached casualty |

The unrelated control survived every case. Its target was cleared whenever the referenced tracked row was withheld. The reopen phase passed no seed argument and matched every installed-fence decision. The post-replay SQLite database retained two registrations, one casualty, the original authority revisions and one seed record. The observed output is in the [local replay report](../.local/squad-seed-replay-cohort330-verified/report.json).

## Remaining native evidence

To prove native publication, capture the production `squad-v1` frames for the known stock members when their actual maps are active. The current cohort used the inventory and casualty probes. Its durable tags were derived for the authority test, while the production exporter uses saved squad and member records such as `zonem_squad_world_probe` and `zonem_squad_roster_live_member`. A native trial needs to verify the exporter sees those records and the canonical member bindings. Capture each relevant worker boot and frame, its observed native slot and `zonem_entity` lifetime key, and the online group and detached corpse evidence. The retired or independent control must actually expose a known member in its input frame before a withheld presentation can count as a native duplicate check. The receiver must provide its own real input and an accepted scene or lookup after reopen. Offline ALife observations alone establish the roster catalogue and lineage.

## Reference decisions and tests

- In CoP, `CALifeStorageManager::load` reserves the exact saved IDs in its registry through `PerformIDgen`. `xrServer::Process_event_ownership` reparents before broadcast and `PerformMigration` does not transfer the object into another active match. The replay probes ownership decisions at the analogous ZoneM publication boundary using copies of the same seed. [CoP ID restore](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L98) · [CoP ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp#L48) · [CoP migration](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp)
- xrRazom claims the host squad row before linking its peer members. The ALife save and restore hooks retain peer DB state tied to the native save and generator. ZoneM uses independently loaded worker directories and retains their lineage and authority in a separate world database. [xrRazom squad row](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L169) · [xrRazom save and restore](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998)
- Pinned Monolith restores IDs within the current world registry and drops a removed member's live group link. The archived roster preserves the dead member's original identity even though its observed group is detached. The replay exercises the existing ZoneM per-frame gate and cached lookup path. [Monolith reload](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L141) · [Monolith member unlink](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L153) · [ZoneM publication](../src/squad-publication.mjs)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/squad-seed-replay.test.mjs test/squad-seed-store.test.mjs test/squad-publication.test.mjs
```

All 22 focused tests passed with the private archive present. The archive-dependent tests skip if the native run is absent. The protocol fixture runs independently of the archive. No native processes ran for these checks.
