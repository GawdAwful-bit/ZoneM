# Concurrent native squad checkpoint clone

Run on a Windows game host with a quiescent disposable source Game and an unused output path outside it.

```powershell
node harness/squad-roster-live.mjs --live --source .local/hidden21 --root .local/squad-roster-live-run
```

The harness provisions both workers from that Game, then starts one Cordon worker. It reuses the existing `squad-world` observer, with selection limited to three members in the private copy. The observer selects a living ordinary stalker squad, checks its commander and group links, and stores the squad tag in Marshal state. The companion probe checks all three live native objects and writes an independently generated member tag to each member's Marshal state. Subsequent reads bind the tags to that group, CSE name and section. Receipt frames also carry the actual epoch written by the worker adapter.

The baseline comes from a new live observation. The earlier squad75 report established the viable probe path with stock advanced squad 19423, commander 19424, and three living members across a Marshal save and restore. This harness does not read or reopen that run's game directories.

## Publication and bounded recovery

1. Take a verified live Marshal checkpoint containing the member tags. Reuse `recoverWorkerSave` to copy the committed native and companion files while the original stays running. The worker adapter checks both files and the unchanged source manifest and lock. The destination opens the copied checkpoint in a fresh private Cordon world.
2. Register only the original world in the existing squad authority journal. Both processes must return advancing frames for the same squad, complete member tag bindings, and commander. The destination uses an independent private world ID and boot epoch. Both are observed as native online copies. Only the owning world may publish through the harness's authority projection.
3. Request a normal owner shutdown and require a fresh Marshal save. Reopen the authority journal while the clone is still running. A fresh clone observation must produce zero publications during the outage. Restart the owner once from its new committed save and require a new epoch, the same tags, and exclusive publication at revision 1. Take another advancing sample from both workers after recovery.

Each evidence wait is bounded to 100 seconds. An overall eight-minute deadline stops new work and the worker adapter handles cleanup of the exact private children it started. The run leaves its two private workspaces, authority database and `report.json` for inspection. The report records observed epochs, advancing sequences and actual gated publications. Expect one publication in each concurrent phase and zero while the owner is stopped. A changing native roster, death, unbound member or unconfirmed save can stop the run.

This is a checkpoint **clone** on the same map. Both ALife processes may simulate their native copy. The single-owner claim is about the harness publication stream. The harness does not move one squad into an existing native world or resolve native IDs, scripts, inventory and quests across independent saves. The production publication and action paths do not use this bridge. [Cold handoff](squad-handoff.md) · [Cross-map authority fixture](squad-reconcile.md)

## Reference decisions

- CoP PvP invokes `PerformMigration` inside one server entity table. The pinned sender is a stub and client migration messages have no implemented handlers. The ALife loader reacquires saved numeric IDs in its restored registry. A clone can therefore present the same locally valid IDs twice. The harness adds a publication decision keyed by persistent tags and the designated private world identity. [Migration stub](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp) · [Client messages](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L262-L272) · [ALife loader](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L104-L124)
- xrRazom reserves host-supplied squad IDs before linking peer members, follows the commander, and pins peer mirrors against saving and switching. The harness similarly separates observation from publication. Its clone stays a stock private ALife world and never acquires the original's publication authority. [Squad rows](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L135-L201)
- Pinned Monolith restores IDs before registering ALife objects. The group implementation links living native members and supplies `commander_id` and `squad_members`. The probe reuses those checks and stock `se_save_var` and `se_load_var` from Anomaly's `_g.script` for fixture tags. [Monolith loader](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L137-L162) · [Native group](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp)

## Verification

```powershell
node --test test/squad-roster-live.test.mjs test/squad-world.test.mjs test/squad-reconcile.test.mjs
```

All 10 focused tests passed. The Lua and SQLite fixtures exercise stale epochs, missing or unbound members, assignment and read-only restore, reused member tags, and publication from the original world only. A mocked worker adapter exercises the complete harness and confirms publication counts of one, one, zero, one and one, with just one owner restart. The native Windows run also passed. Two Cordon workers loaded copies of one checkpoint containing a three-member squad. The publication counts matched the fixture through the owner restart while the clone remained online. The harness filtered snapshots using the durable binding. This does not import a squad into an independently evolved world or enforce filtering in the production server. Recheck the pinned upstream paths using local `git grep HEAD` and `git show HEAD:path` on each follow-up and record both reference decisions with the new evidence. [Repository workflow](../AGENTS.md) · [Pinned references](references.md)
