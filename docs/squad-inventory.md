# Native stock squad inventory probe

Run this opt-in command from the Windows checkout with a quiescent stock ZoneM Game source and a new output directory whose parent already exists.

```powershell
node harness/squad-inventory.mjs --live --source .local/garbage7 --root .local/squad-inventory31
```

The command provisions its own private Cordon worker and installs the inventory probe there. The standard provisioner skips source appdata and may hard-link large stock archives. Keep the source archives unchanged during the run. The worker and `report.json` stay under `--root`. Ctrl+C requests normal worker shutdown.

To require an offline weapon measurement, use a fresh output directory
and add `--require-offline-weapon`.

```powershell
node harness/squad-inventory.mjs --live --source .local/garbage7 --root .local/squad-inventory35 --require-offline-weapon
```

This selects an eligible stock squad on a different map with an offline weapon already in
its inventory. It excludes transient offline objects in Cordon during startup. It waits for the stock simulation to supply a candidate
and never forces an entity offline. The same weapon must be observed
offline with the same round count before and after the checkpoint and
in both post-restart observations. If there is no qualifying squad or no
matching offline measurement, the run exits with status `1`. The
`offlineWeaponsAcrossRestart` report field lists qualifying item IDs and
round counts, including zero. The existing command still works without
the flag and records this field when such observations occur.

## What the probe checks

By default the probe selects an existing ordinary loner squad on the simulation board in Cordon, preferring the largest eligible living roster. It excludes story and companion NPCs. It adds a private Marshal tag to the selected squad as evidence of identity after reload. It observes stock AI and inventory without issuing gameplay commands.

Every member and direct inventory child is keyed by native server ID. The probe checks the member's squad back-reference, looks up every ALife child, checks each child's `parent_id`, and scans the ALife registry for reverse ownership. For an online member it also compares the native inventory iterator, object presence and parent against ALife. An unresolved transition or ownership disagreement fails the phase. The report distinguishes a missing ALife lookup, a returned ID mismatch and a parent mismatch. Item-level issues include the requested IDs, owner online state, iterator presence and the observed ID, parent, section and class from each available lookup. Invalid conditions, unsupported nested children, duplicate IDs and cap overruns invalidate the entire frame.

Stock Monolith can attach a runtime-only bolt to an online stalker. A missing ALife entry is accepted only for a live object with the exact requested ID, the stock `bolt` section and `II_BOLT` class, the native `obj_bolt` class ID and the same online owner. Matching bolts appear in each frame's `runtimeBolts` telemetry, including whether the live inventory iterator found them. They are outside the persistent item comparison because the engine omits them from saves. If the ALife lookup returns a conflicting ID or parent, the probe reports the conflict even when the live object looks like a stock bolt.

Rows include item ID, owner ID, native name and section, online state, condition and applicable round counts. Online rows use the live item's current condition, ammo-box count or loaded weapon count. They retain the server condition and server weapon count as separate measurements for diagnosing stale server mirrors. Offline weapon rows use `CSE_ALifeItemWeapon::get_ammo_elapsed()` for both `rounds` and `serverRounds`. At the pinned engine revision the getter returns the unsigned `a_elapsed` field serialized by the weapon's state and update packet writers. The count describes the stored active feed. A separate grenade feed or other secondary feed is outside this measurement.

Offline ammo-box rounds remain unavailable because the pinned Lua API exposes no read-only getter for that server field. An unavailable count is recorded as `null`, distinct from zero. The report lists unavailable counts, online versus offline observations, and live versus server discrepancies. Coverage applies to direct ALife inventory and the measured fields. Weapon upgrades, cartridge types, use counts, container contents and cross-world transfer are outside this probe's scope.

The harness captures advancing frames before and after a live checkpoint, performs a graceful shutdown, and reopens the same private world from the shutdown generation. It requires the original tagged squad on restore and compares the roster, commander, item IDs, owners, sections, conditions and measured round counts across the run. A difference can come from ordinary stock AI activity between observations. The report records the fields that changed. The live checkpoint is verified in place. The graceful shutdown save is the generation loaded by the second boot.

## Report and exit status

- `0` means the observed identities and measured values matched, with round counts available for every applicable item in the comparisons. The coverage totals show which item types the squad actually carried.
- `2` means identities and all measured values matched, with unavailable round counts for one or more offline ammo boxes.
- `1` means provisioning, save, identity, observation or comparison failed. `report.json` contains the available observations and diagnostics once the run directory has been created.

Run the fixture tests without starting Anomaly.

```powershell
node --test test/squad-inventory.test.mjs test/squad-world.test.mjs test/worker.test.mjs
```

## Live result

A patched Cordon worker restored a two-member novice squad with four persistent items. Each member kept the same PDA and weapon. The PM retained eight rounds and the SVT-40 ten, with matching observed condition and ownership. Two live-only bolts were tracked separately. An earlier probe lacked the fields to identify its rejected child. This run had no separate ammunition boxes or offline inventory and cannot validate those cases.

A second live test selected two briefly offline Cordon stalkers during loading. They became active before the checkpoint. Both weapons retained their 7 and 16 rounds but the run correctly failed the offline requirement.

With the cross-level selector, the Cordon worker observed an existing three-member squad in Rostok. All three PDAs and all three weapons remained offline through the checkpoint and cold restart. The short TOZ-34 retained two rounds, the OTs-33 retained 27 and the SKS retained ten. No separate ammunition boxes were present. This verifies persistence in one world and does not import items into a second worker.
