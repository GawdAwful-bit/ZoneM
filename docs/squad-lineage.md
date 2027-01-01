# Verify the second stopped squad handoff

The second handoff continues the same authority from adopted Garbage to a freshly reserved Darkscape worker. The new adapter builds the existing `adoptWorldCheckpoint` proof from native observation strings. It compares the exact surviving roster, successor, detached casualty, measured item IDs, parents, condition and rounds. The probes validate the expected activation separately on each map. The compared state excludes transient online flags and verified client-only bolts. The first handoff's full-frame digest includes those fields and cannot be reused for this cross-activation comparison. [First native cohort handoff](squad-cohort-live.md) · [Protected adoption contract](squad-world-checkpoint.md)

## Audit the available archives

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/squad-lineage.mjs --cohort .local/cohort330 --native .local/seed376 --work .local/squad-lineage-audit-next
```

The command checks the original authority fingerprint against the native capture and queries a read-only disposable SQLite copy. The audit passed against the existing archives and reported `archive-not-adoptable`. Garbage still owns revisions `3` and `2`. The two genuine Darkscape population frames came from a private observation run. The archived authority has no Darkscape reservation under Garbage, and the capture lacks a paired stopped-source and cold-receiver proof, including watched-item and direct-inventory samples for both cohorts. These inputs cannot establish the second handoff. [Audit report](../.local/squad-lineage-audit-seed376/report.json)

## Run the second native handoff

Run from `E:\ZoneM` with a closed, archived stock DX11 Game directory under `.local`. Each invocation requires a new output directory. `--verify` reads the original report, exact retired seal and retained Garbage and Cordon save pairs. It starts no processes. `--live` verifies the copied authority transaction and directory identities before staging any native worker.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/squad-lineage-live.mjs --verify --source .local/cohort330 --work .local/squad-lineage-live-verify-next
$game = 'E:/ZoneM/.local/closed-stock/Game'
node harness/squad-lineage-live.mjs --live --source .local/cohort330 --game $game --work .local/squad-lineage-live-next
```

The live coordinator creates a separate copy of the original SQLite authority and rebinds only the directory keys to its private roots. It retains a copy of the original Cordon retirement seal and its verified save pair. The Darkscape worker is reserved before any save or observer script is staged there. The coordinator runs the Garbage source observer, an isolated transition bridge, the reserved Darkscape observer and the adopted Darkscape observer sequentially. Each cold observer uses a boot-scoped native quit receipt so it stops without replacing its selected generation.

The bridge restores missing Marshal identity records only after validating the original stock cohort and its online casualty. It verifies both groups before export and never changes the archived Garbage generation, NPC state or item ownership. The reserved worker obtains both cohorts' native proof and authentic `squad-v1` rows before adoption. The normal publication guard must withhold the three tracked rows through the pending reservation. After adoption and database reopen, the coordinator releases only the verified Darkscape seal and boots that exact generation again. It requires the same measured cohort and a new native epoch with both survivors and the corpse admitted. The Garbage and Cordon seals remain.

The output directory retains `report.json`, raw native worker frames, the private DB and worker files. A failure leaves the diagnostic phase and the `committed` flag. When `committed` is true, ownership has already moved even if the follow-up observation failed. A failed follow-up keeps the private receiver fenced when the controller has released its cold seal. `--timeout-ms` accepts 10,000–180,000 milliseconds per observation phase and defaults to 90,000. Ctrl+C requests private shutdown.

## Repeat the `lineage396` trial

The Garbage boot completed its casualty and both direct inventory probes. The item probe refused to emit because a stock six-round ammo box was attached to the detached corpse and missing from the pre-death watch list. The same committed `.scop` in the original archive and failed run contains the exact box ID, owner and six rounds in its ALife spawn and update packets. The controller now includes that box in the watch and requires the post-transition Darkscape export to preserve its ID, parent and serialized quantity. Darkscape's live probe independently checks the rounds. The previously recorded `.local/seed376` bridge export lacks this box, so the checker refuses it. That export came from an earlier observation trial. The current bridge still needs a native run to establish whether it preserves the box.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/squad-lineage-live.mjs --live --source .local/cohort330 --game .local/lineage396/owner --work .local/lineage396-retry
```

The stopped `lineage396/owner` supplies the game files. Provisioning excludes its appdata and ZoneM probe overlays. The retry uses a fresh private work directory. If the bridge drops the box, the report stops at `verified-native-bridge-export` with `committed: false`, before Darkscape staging or ownership transfer.

## Native coordinator integration

1. Continue inside a new disposable run that already completed the first protected Cordon → Garbage adoption. Use the same world database and directory-bound identities throughout. Call `lineageBaseline(firstReport)` for the trusted first report. This test uses the exact retained adopted Garbage generation. Keep that generation unchanged while the private Garbage observer checks it. Start from an unmodified captured generation and use the common-root observer stop path that preserves the selected checkpoint.
2. Provision an unused Darkscape directory and call `authority.reserveCheckpointDestination` with the adopted Garbage worker and retained generation before staging or starting the receiver. If the private world already has a stored seed fence, extend its branch list from this reservation before adoption. Export a whole-world descendant of that generation through the private native graph transition used by `squad-seed-native`. Keep the source and bridge isolated, and preserve the original adopted Garbage generation. Cold-load the export only in the reserved Darkscape directory. [Native bridge procedure](squad-seed-native.md) · [Seed extension contract](squad-seed-store.md)
3. Use `renderLineageProbes(level)` in each private cold boot. The outputs are stock-derived Lua scripts for the native primary casualty and watched-item probe, the primary survivor inventory probe, and the secondary inventory probe. Write the four control files returned by `lineageControls(baseline)` under the worker mailbox. Capture two complete, advancing sets of the four raw outputs per worker. Each set must be read within three seconds. Record `worker-epoch.txt` and the exact committed generation loaded in that worker. The actor stays in Garbage for the source observations and in Darkscape for the receiver observations.
4. Stop those exact processes while preserving their observed generation files. Through the existing trusted controller, acquire the private worker locks exclusively and write `squadCheckpointSeal` with `retired` for Garbage and `verified-cold` for Darkscape. Keep both seals across the attempt. Pass the private world database path to `adoptStoppedLineage`. Its preflight and the production adapter open the same SQLite file. The production adapter checks both native files and Marshal companions, boot markers and locks, and commits the cohort atomically. It will refuse a receiver already used for independent simulation. Release only the verified receiver seal after successful adoption and through the controlled boot procedure. The retired Garbage and Cordon seals remain fenced.

Each stopped node supplies its worker handle, root, epoch, generation and state. The destination also supplies `origin`, the exact Garbage generation. The trusted controller binds each raw observation to the generation actually cold-loaded there.

```js
const baseline = lineageBaseline(firstReport);
source.observations = { generation: source.generation, frames: [sourceFirst, sourceLast] };
destination.observations = { generation: destination.generation, frames: [coldFirst, coldLast] };
const adopted = await adoptStoppedLineage({ databasePath, baseline, source, destination });
```

Each frame is `{ casualty, trackedItems, primaryInventory, auxiliaryInventory, skewMs }`, where the first four fields are the untouched UTF-8 mailbox strings. They come respectively from `squad-casualty-sample.txt`, `squad-reconcile-items-out.txt`, `squad-inventory-out.txt`, and `squad-cohort-inventory-out.txt`. Restore-only probes keep the existing native group markers. The validator refuses missing measurements, unknown item identities or quantity, live/serialized condition or magazine disagreements, changing native roster state, and inventory drift. With the observed cohort, success advances revisions `3` and `2` to `4` and `3`, keeps the same death, and retires Garbage as well as Cordon. The live coordinator now drives the reserved capture and projection checks. The archive CLI performs no adoption.

## References and verification

- CoP `CALifeStorageManager::load` reserves native IDs through `PerformIDgen` before registering the existing objects. `xrServer::PerformMigration` returns without moving them between active match registries. This test uses closed native generations and a separate durable authority chain. [CoP load](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_storage_manager.cpp#L108) · [CoP migration](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp)
- xrRazom claims the host squad identity before linking members on a peer. `xrr_on_alife_save` associates peer state with a native save, and `xrr_on_alife_ids_restored` rebinds after the engine replaces the live registry. ZoneM verifies the complete stopped cohort and transfers its existing authority once. [xrRazom squad binding](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L169) · [xrRazom save and reload](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998)
- Pinned Monolith saves the ALife object and world registries together. `CALifeUpdateManager::change_level` saves after assigning the actor's destination coordinates, and `CSE_ALifeOnlineOfflineGroup::unregister_member` clears a detached member's live group link. The validator keeps the original corpse identity independently of the surviving roster. [Monolith load](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L141) · [Monolith level-change save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L234) · [Monolith group unlink](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L153)
- CoP and Monolith serialize ALife children alongside their parent. xrRazom's save and registry-rebind hooks preserve multiplayer identity across a native load. Monolith's `CSE_ALifeItemAmmo` writes `a_elapsed` in both its spawn state and update packet, but its server Lua registration exposes no count accessor. ZoneM's trial reads both stopped values from the verified version-6 save and checks the live value after the level switch. [CoP registry save](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/alife_object_registry.cpp) · [xrRazom registry rebind](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998) · [Monolith ammo packets](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrServer_Objects_ALife_Items.cpp#L872) · [Monolith ammo Lua](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrServer_Objects_ALife_Items_script.cpp#L61)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/squad-lineage.test.mjs test/squad-world-checkpoint.test.mjs test/squad-common-root-cohort.test.mjs
node --test --test-concurrency=1 test/squad-lineage-live.test.mjs test/squad-lineage.test.mjs test/squad-seed-admit.test.mjs test/squad-world-checkpoint.test.mjs
```

The focused fixtures compile the native probe overlays, validate cross-activation failure cases, and run two real SQLite adoptions through the protected transaction using synthetic tiny save pairs and native-format fixture receipts. They verify the surviving roster, immutable death and both earlier authority denials after reopen. The live coordinator's offline checks use the real archive for the fork and reservation, verify the stop protocol with a child double, and validate the private bridge script. The source fingerprint check passed for `cohort330`. No game ran in this verification. The source report stays outside version control.
