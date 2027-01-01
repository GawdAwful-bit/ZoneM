# Project the captured Darkscape worker frames

`harness/squad-seed-admit.mjs` feeds managed population sequences 10 and 11 from the closed `.local/seed376` Darkscape boot into `openStoryWorld` and the normal population guard. It reads the original bytes, validates their epoch and native observations, and compares the second frame with that worker's retained population mailbox. It checks the `.local/cohort330` authority hash and follows the retained native and Marshal pairs from the adopted Garbage generation through the private bridge export and the Darkscape shutdown save. Both input archives stay read-only.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/squad-seed-admit.mjs --cohort .local/cohort330 --native .local/seed376 --work .local/squad-seed-admit-next
```

The command uses two separate SQLite files and inert worker directories inside a fresh `.local` work path. It exercises lookup and the client-shaped population view without starting a game or a server.

## Authority decisions

| Authority used for both native frames | Tracked rows per frame | Other rows per frame | After reopening |
| --- | ---: | ---: | --- |
| Archived Garbage owner, Darkscape reservation pending | 0 | 37 ordinary, 2 story | Same |
| Fresh, independently registered Darkscape test authority | 3, including the detached corpse | 37 ordinary, 2 story | Same |

The archived case copies the actual authority DB, verifies its committed adoption, and rebinds the three archived directory identities to inert copies. It installs the seed fence and uses the real checkpoint reservation API for a fresh inert Darkscape directory before extending the fence. The authentic Darkscape capture stays bound to its recorded frame epoch in this offline projection. Its tracked rows are withheld under the pending reservation. Garbage retains both original squads at revisions `3` and `2`, with the single original death. The existing retired Cordon and independent Garbage identities still lack roster authority. The recorded move count stays at one and the new reservation stays pending.

The second case creates a separate empty authority database. It registers the two verified original rosters to a new Darkscape test owner through the ordinary authority API. The native death row records the casualty once and advances the primary squad to revision `2`. The intact squad stays at revision `1`. This database has zero checkpoint moves and carries no continuity of ownership from the archived Garbage world. The test proves the production projection accepts the original native bytes when this independent test authority owns the roster.

Each authentic frame contains two target links, both between unrelated rows. Both links survive under both authority decisions. There is no authentic incoming target link to the tracked squad in either frame. The separate constructed test covers target removal after a referenced squad member is withheld. The capture came from a single Darkscape boot. The archived stale identities are verified by authority checks, and an actual broadcast from a stale native branch still needs its own capture.

## Remaining checkpoint proof

The live capture had already run in Darkscape before the inert reservation in this rehearsal. It can prove native row contents and private save lineage. A real transfer requires a destination reserved before any staging or native start, a verified retired seal on the actual Garbage owner generation, and cold native observations from that reserved Darkscape destination for the complete cohort. The controller must verify the matching generation evidence, roster, deaths and boot markers and commit through `adoptWorldCheckpoint` before it can publish those rows as the continued archived world. [Checkpoint contract](squad-world-checkpoint.md) · [Native capture](squad-seed-native.md)

## Reference decisions and verification

- CoP `xrServer::Process_event_ownership` checks the acting client and updates the entity parent before broadcast. `CALifeStorageManager::load` restores the original IDs in one registry and `PerformMigration` returns without transferring the native object to another running match. ZoneM likewise checks authority before projecting native identity, with separate directory ownership for independent workers. [CoP ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp#L53) · [CoP load](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L103) · [CoP migration](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp)
- xrRazom claims the host squad ID before linking the peer group and pins the mirror. Its ALife save hook stores the peer state with the native generation, and its restore hook reinitializes the generator reservations. The archived ZoneM lane retains its persisted owner across restarts, and the new test lane establishes authority independently before projecting. [xrRazom squad row](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L169) · [xrRazom ALife reload](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998)
- Pinned Monolith restores IDs in the loaded ALife registry and clears a removed member's group link. The genuine Darkscape frame retains the old commander's member binding with zero health and the `dead` claim. The durable death decision still follows the current ZoneM owner. [Monolith ID restore](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L141) · [Monolith group unlink](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L153) · [ZoneM publication](../src/squad-publication.mjs)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/squad-seed-admit.test.mjs test/squad-seed-native.test.mjs test/squad-publication.test.mjs test/squad-world-checkpoint.test.mjs
```

All 30 focused tests passed with the private archives present. The archive-dependent test skips when those inputs are absent. The constructed target test runs independently.
