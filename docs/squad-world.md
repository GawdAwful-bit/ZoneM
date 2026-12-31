# Native stock squad checkpoint harness

From the checkout on the Windows game host, use a quiescent disposable
ZoneM `Game` source and a new output directory whose parent exists.

```powershell
node harness/squad-world.mjs --live --source .local/garbage7 --root .local/squad25
```

The explicit `--live` switch runs Anomaly in a newly provisioned private
Cordon worker under the output directory. The probe script is installed only
in that worker. It uses the worker's existing checkpoint and shutdown paths.
The source is read through the standard provisioner, which skips launcher
appdata. Large stock database archives may share read-only content through
hard links. Keep the source stock archives unchanged during the run.

The probe selects one existing ordinary loner squad from the stock simulation
board. It considers standard common loner squad sections in Cordon, excludes
story and companion entities, and prefers more living members. It reads
`commander_id()`, `npc_count()`, and `squad_members()` from the native group and
verifies each member's CSE and group back-reference. It records engine IDs,
names, sections, online flags, health, and the squad's graph location. The
only write to simulation state is a test tag through `se_save_var` on the
selected group. The procedure does not spawn, move, arm or heal any entity.

The run verifies a marshaled live checkpoint and the following graceful
shutdown save, then restarts that same worker from the shutdown generation.
Restore mode reads the expected group's stock script-storage tag and has no
selection or tag-writing path. A passing run finds the original native
squad, commander and complete roster in two advancing frames after restart,
and commits another graceful shutdown save. The harness verifies native
`.scop` and Marshal `.scoc` checksums and the generation links.

The run uses stock scheduling. If the chosen squad loses or replaces a
member before the checks finish, the exact-roster check fails. Keep the
report and retry with a new output directory if that happens naturally.
The private actor stays in Cordon. The probe records the squad's sampled
graph level even if the squad moves offline, without requesting a move
or waiting for cross-map travel. A pass establishes identity within one
saved ALife world. See the [ALife audit](alife-audit.md) for cross-map
ownership constraints.

The output directory retains `report.json`, all private worker logs, and the
worker's most recent saved generations. The report includes observed squads,
generation fingerprints, and any failure. Ctrl+C requests cleanup through
the normal worker shutdown path.

## Fixture tests

```powershell
node --test test/squad-world.test.mjs test/worker.test.mjs
```

The Lua regression loads the actual probe in Lua 5.1 with the stock binding
shapes mocked. It covers eligibility, real roster/commander checks, the
persistent-tag read path, and refusal to tag a replacement on restore.
These tests do not start a game.

## Live result

The patched Cordon worker selected an existing stalker_sim_squad_advanced with three living sim_default_stalker_1 members. The same commander, three-member roster, native squad ID and persistent tag survived a live checkpoint, clean shutdown and cold reopen. The harness did not move the group to another level. Independent worlds still need an explicit ownership transfer.
