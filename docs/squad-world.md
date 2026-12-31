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
In the baseline run the private actor stays in Cordon. The probe records the squad's sampled
graph level even if the squad moves offline, without requesting a move
or waiting for cross-map travel. A pass establishes identity within one
saved ALife world. See the [ALife audit](alife-audit.md) for cross-map
ownership constraints.

The output directory retains `report.json`, all private worker logs, and the
worker's most recent saved generations. The report includes observed squads,
generation fingerprints, and any failure. Ctrl+C requests cleanup through
the normal worker shutdown path.

## Native actor travel

```powershell
node harness/squad-world.mjs --live --travel --source .local/garbage7 --root .local/squad30b
```

This opt-in mode runs the baseline checkpoint and cold restore first.
It then sends the private actor from Cordon to Garbage and back inside
the same worker process. The harness uses the stock `change_level_now`
function with the verified game-graph edge Cordon 366 ↔ Garbage 763.
The probe reads the destination position and level vertex from the
engine graph and checks the destination level before sending each request.
The engine writes a level-change autosave and reconnects internally.
The travel receipts and squad observations carry the run's tag across
the Lua reinitialization.

At each arrival, the harness checks the actor's actual loaded level,
the original tag and the exact native commander and roster. While the
actor is in Garbage, the harness requires an advancing frame where the
same squad is still on a different graph level and the group and all
members are offline. The actor returns to Cordon for the final verified
checkpoint. The harness issues no movement to the squad. A squad that
dies, changes roster, or follows the actor's map before the offline
sample can make the run fail.

The report records both arrivals and their following frames under
`travel`. If the run cannot return to Cordon, cleanup preserves its
last committed ZoneM checkpoint. The probe can request a native quit
while in Garbage, where the standard Cordon worker's save mailbox is
inactive. An interrupted run does not need a second worker.

Stock `_g.script` level change ·
[Native level-change save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175-L265) ·
[Native reconnect](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level.cpp#L1009-L1031) ·
[Checked game-graph edges](alife-audit.md#verified-graph-edges)

## Fixture tests

```powershell
node --test test/squad-world.test.mjs test/worker.test.mjs
```

The Lua regression loads the actual probe in Lua 5.1 with the stock binding
shapes mocked. It covers eligibility, real roster/commander checks, the
persistent-tag read path, and refusal to tag a replacement on restore.
It also simulates the Cordon–Garbage round trip and Lua reloads to check
one-shot travel receipts and offline observations on the away leg.
These tests do not start a game.

## Live result

The patched Cordon worker selected an existing stalker_sim_squad_advanced with three living sim_default_stalker_1 members. The same commander, three-member roster, native squad ID and persistent tag survived a live checkpoint, clean shutdown and cold reopen. The harness did not move the group to another level. Independent worlds still need an explicit ownership transfer.

A separate live `--travel` run kept the same registered one-member novice squad across native Cordon to Garbage travel and back. The group and commander remained offline in Cordon on two successive samples while the actor was in Garbage. The group was still offline in Cordon at the first return samples. The tag and roster survived both transitions. This was a single saved world and one moving actor. No cross-process import was attempted.

## Activating a relocated squad

```powershell
node harness/squad-world.mjs --live --relocate --source .local/hidden21 --root .local/squad-new
```

This opt-in test runs only inside a fresh private worker. After cold recovery it calls stock `TeleportSquad` once for the original tagged squad, moving it to Garbage graph vertex 763. The actor stays in Cordon until every member resolves to Garbage and has gone offline. The actor then loads Garbage. The test checks every member against its living native level object and allows eight additional half-second samples before leaving. Once the actor returns to Cordon, every squad member must still belong to Garbage and have no live Cordon object. The ordinary `--travel` control leaves the squad in place.

An initial two-member run activated both stalkers in Garbage, then timed out on the immediate return. With the extra observation period, an advanced one-member squad passed all three phases and clean shutdown with the same tag, member, commander and health. This exercises a forced move in one saved world. Natural routing and cross-process transfers still need separate evidence.

Use the [cold handoff harness](squad-handoff.md) to test that same native world
in a freshly provisioned Garbage worker after the source process exits.
