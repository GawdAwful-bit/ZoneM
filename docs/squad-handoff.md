# Cold native squad handoff between private workers

Run from the checkout on a Windows game host. Use the same verified game
build for both workers, a quiescent disposable source Game folder, and an
unused output directory.

```powershell
node harness/squad-world.mjs --live --handoff --source .local/hidden21 --root .local/squad48
```

This mode transfers a complete native ALife checkpoint into a fresh
Garbage worker. The source and destination run one at a time. The
existing `--travel` and `--relocate` modes still complete within one
worker directory.

1. Provision two fresh private game directories. Select an existing ordinary
   stock Cordon squad, record its native IDs and commander, and tag it once
   in Marshal storage. Verify the baseline live save and cold restore.
2. In the restored source, use stock `TeleportSquad` and
   `change_level_now` at the verified Cordon–Garbage edge. In this fixture
   only, assign a real Garbage smart terrain as the squad's new job. First observe
   the squad offline in Garbage with the actor still in Cordon. Then
   verify the same roster has bound living native objects after the
   private actor follows. Request a uniquely named native save in Garbage.
3. Require the matching Marshal checkpoint receipt and a clean exit of
   the exact source child. Acquire a retirement lock on the old worker.
   Verify and copy the named `.scop` and `.scoc` pair to a staging
   directory with its manifest, then publish the destination appdata
   with one directory rename. The old worker lock stays in place after successful
   publication.
4. Start the destination through the regular Garbage worker adapter.
   Verify the saved actor level, native group ID, original tag, commander,
   and complete roster in advancing frames with living native objects.
   Graceful shutdown must commit a Garbage save that retains the
   imported generation.

The run leaves both disposable worker directories and `report.json`.
The report records the export, imported save fingerprints, destination
observations and final generation under `handoff`. Reuse the source
Game only with a new output root. The retirement lock means this
harness will not accidentally reopen the old copy of the world. If
interrupted during staging, leave that run directory untouched and
retry in a new one.

This step moves the entire native world, including the squad and the
native inventory records in its checkpoint. It does not merge a squad
into another existing world or transfer authority between simultaneously
active maps. The destination check verifies identity and binding, not an
item-by-item inventory comparison. The [inventory probe](squad-inventory.md)
covers measured inventory fields across reload in one world. A natural
roster change or failed level load can stop this run before publication.
Routine live-world and player persistence wiring does not invoke the
handoff harness.

## Native Windows result

Two attempts with teleport alone exposed the same problem. The original
Cordon job survived the move. One group had already returned to Cordon
by observation six while the actor was in Garbage. Inspecting stock
`_g.script` (`TeleportSquad`), `sim_board.script` and
`sim_squad_scripted:get_script_target` explained why. The handoff
fixture now uses `SIMBOARD:assign_squad_to_smart` and sets the scripted target.
Ordinary worker simulation and the relocation control are unchanged.

A fresh Windows run with the assignment passed for an advanced stalker
squad of three. Group 19423, commander 19424, all members and the
original tag survived the source reload, offline transfer, activation,
source retirement and two consecutive destination observations. The
destination committed a fresh checkpoint on shutdown. These numeric IDs
are specific to this test world.

## Reference decisions

Vanilla PvP's disconnect path attempts a migration call within one match
entity table. Its pinned `PerformMigration` returns immediately, and the
commented deactivate and activate messages provide no transfer contract.
Its single-player ALife loader preserves the saved object IDs as it
rebuilds one registry. This harness uses the equivalent stock ALife
save/load path.
[Vanilla disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_CL_disconnect.cpp#L27-L49) · [Migration stub](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp#L4-L27) · [Single-player registry load](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L97-L124)

xrRazom attaches host-owned creature IDs to peer squad mirrors and pins
those groups against scheduling, switching and saving. Its host binds
peer-side persistence to the native save, and restores reservations
after ALife IDs are rebuilt. A mirror is not an authoritative portable
squad. ZoneM keeps the source fenced and loads native records together
with their matching script save in the new process. No upstream mirror
code or packets are reused. [xrRazom squad mirror pins](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L135-L195) · [xrRazom host save hooks](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998-L1041) · [Pinned Monolith load order](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L126-L162)

## Automated checks

```powershell
node --test test/squad-handoff.test.mjs test/squad-world.test.mjs test/squad-inventory.test.mjs test/worker.test.mjs
```

The fixture verifies that live locks, missing or mismatched receipts, and
incomplete checkpoint pairs block publication. It exercises the real worker
adapter with a mock executable launch to verify the Garbage load argument
and rejection of the retired source. The mock Lua test checks the
destination probe is read-only, the source issues one tagged save, and the
receipt requires both native save files. No game is started by these tests.
