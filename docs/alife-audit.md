# ALife ownership and cross-map squads

**Finding.** One Monolith single-player simulation already owns the full
offline game graph. A native squad can move between Cordon and Garbage in
that world and retain its members. The process binds live game objects only
for the private actor's loaded level. Each current ZoneM map worker starts
or restores its own full ALife world, so moving a squad to another game
vertex in Cordon's process leaves it in Cordon's world, even if its new
vertex belongs to Garbage. A second worker cannot see that transfer.
[Dedicated worker startup](../dedicated/server.mjs) · [Current-level registry](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_graph_registry.cpp#L60-L95)

The quickest native proof is one disposable worker and one saved world
crossing Cordon to Garbage and back. For simultaneous players on both maps,
the quickest useful increment is a staged handoff for one ordinary stalker
squad, using an explicit ID and a durable owner. There is no stock
cross-process handoff in the inspected bindings.

## What the engine owns

| State | Source finding |
| --- | --- |
| World-wide server entities | `alife():iterate_objects(fn)` walks the current process's object registry, including offline objects. Returning true stops iteration. The separate `iterate_level_objects_of_clsid` walks the current level registry and must not release entries during iteration. Collect IDs first and resolve them again before any later operation. [ALife Lua enumeration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L546-L573) |
| Online game objects | The switch scan runs against the actor's level registry. The pinned engine asserts that a CSE's game vertex belongs to that level before switching it online. Offline-capable scheduled CSEs have a separate update path. Going offline destroys the online incarnation, discards non-ALife-controlled children and re-reserves the entity's local ID. Raising switch distance still leaves one loaded level. [Scheduler](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L94-L151) · [Switch implementation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_switch_manager.cpp#L47-L103) |
| Dynamic squad ownership | A squad is a `CSE_ALifeOnlineOfflineGroup`. Its members are live creature CSEs with a back-reference to the group. Registration removes independently scheduled offline members from the graph/schedule registries and removes online members from the independent level switch list. The group follows its commander online and moves its member records together offline. Use the group's graph vertex and member roster for squad ownership. [Member registration and update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L50-L170) · [Group switching and death](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L281-L348) |
| Native movement | The offline group brain takes a smart-terrain task, uses a game-graph path, and advances via graph edges. Changing the graph vertex also updates the local level vertex and position. Stock `sim_squad_scripted:update()` emits `squad_on_after_game_vertex_change(squad, previousGvid, nextGvid, changedLevel)` and `squad_on_after_level_change(squad, previousLevel, nextLevel)` after the update. Treat these as observations and reconcile them with a scan, including after load. The generic smart-target check permits human cross-level targeting with `ALLOW_NPC_LEVEL_TRANSITION = true` and rejects it for monster squads. That rule does not establish that every human squad will choose another map. [Group brain](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group_brain.cpp#L78-L95) · [Graph stepping](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_monster_detail_path_manager.cpp#L228-L286) · Stock squad update, lines 144–247 and 1349–1360 (`sim_squad_scripted.script`) · Stock target policy, lines 5 and 295–318 (`simulation_objects.script`) |

ZoneM's current population feed requires the loaded level to match
`worker-level.txt` and reads poses and health from `level.object_by_id`.
The worker's ALife scan collects online CSE IDs to supplement the bound
objects it can already sample. Neither an off-map group nor a local
unbound creature is a valid live population row. Put cross-map observations
in a separate worker-only feed and leave rendering, hits, and corpse
commands tied to the existing live-object feed.
[ZoneM host script](../dedicated/zonem_host.script) · [Story publication gate](migration.md)

### Verified graph edges

A read-only check of chunk 4 of the pinned stock `all.spawn` found graph
version 10, 34 levels, 5,345 vertices and 13,444 directed edges. The table
lists actual outgoing game-graph edges between the three levels. The
reverse edges also exist. There is no direct Cordon–Agroprom edge. These
are game vertex IDs, distinct from the player portal arrivals. For
example, `esc_space_restrictor_to_garbage_1` arrives at GVID 764 and LVID
188617. Use destination graph and cross-table validation rather than
inferring an NPC crossing from a player portal ID.

| Direction | Source → destination GVIDs |
| --- | --- |
| Cordon → Garbage | 366 → 763, 368 → 766, 640 → 872 |
| Garbage → Agroprom | 777 → 882, 780 → 880, 871 → 1075 |

The check used the existing production digest validation for the input,
then verified that each six-byte edge belonged to the packed edge section
and that the sum of per-vertex neighbor counts matched the graph header.
The same level names appear in the extracted stock simulation configuration.
[Stock-input and portal validation](../src/portals.mjs) · [Packed graph types](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/game_graph_space.h#L82-L123) · [Edge offsets](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/game_graph_inline.h#L110-L117) · Extracted stock map configuration, lines 10–17 (`config/configs/ai_tweaks/simulation_objects.ltx`)

## Saves, identity and the native shortcut

- A native `.scop` is a world checkpoint. The engine saves the game
  header, time, spawn registry, object registry and other registries.
  It writes each savable object as spawn and update packets with eligible
  inventory children. The loader restores the saved IDs in the newly
  loaded simulator, registers the objects, and restores squad membership
  using member IDs resolved in that same registry. Under stock Marshal,
  the matching `.scoc` holds script state, including server-object
  state indexed by local ID. Keep the pair together. ZoneM's manifests
  verify and rotate the pair for the assigned worker. [World save and load](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L46-L166) · [Object packet save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_object_registry.cpp#L29-L89) · [Group packet](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrServer_Objects_ALife_Monsters.cpp#L2257-L2285) · [Group rebind](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_online_offline_group.cpp#L350-L378) · Stock sidecar, lines 160–214 and 247–275 (`alife_storage_manager.script`) · [ZoneM worker persistence](../dedicated/worker.mjs)
- A CSE ID and its generated name are process-local identifiers. A new
  object uses the local allocator, and the generated name includes that
  allocation. Sections describe archetypes shared by many dynamic
  entities. Spawn IDs describe authored provenance. ZoneM's online
  `e…` key can survive an ordinary save/load via `zonem_entity` in
  `se_save_var`, which is keyed by the local CSE ID. It does not identify
  a squad across independently booted worlds. Keep that key for online
  mailbox routing. Assign a durable server-issued squad ID and stable
  member IDs on the owning worker, persist their mappings, and explicitly
  rebind those IDs if importing into a new worker. Tag groups before their
  first online appearance. Authored story IDs remain useful for the
  separate story catalogue. [Local allocation and generated names](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_base.cpp#L98-L141) · Stock object storage, lines 2647–2671 (`_g.script`) · [ZoneM local identity](../dedicated/zonem_host.script) · [Story identity evidence](migration.md#identity-evidence)
- Within one simulation, the extracted stock helper
  `TeleportSquad(squad, pos, lvid, gvid)` moves the group and then each
  member and clears stale Lua vertex hints. The engine's
  `alife():teleport_object` switches online objects offline before
  relocation. Calling it on a member of an online group can move the
  whole group. The group-first helper also covers groups already
  offline. Verify the new group vertex and every member after the
  operation. Use the helper for a deterministic proof, followed by a
  naturally routed test. Do not use teleport to infer that stock
  decisions will eventually cross a given edge.
  Stock helper, lines 522–533 (`_g.script`) · [Engine teleport](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L432-L485)

## Native verification sequence

The [disposable relocation test](squad-world.md#activating-a-relocated-squad) now covers a forced group move, activation in Garbage and deactivation on return. It still uses one world and one active level. The natural smart-terrain route and the independent-worker handoff below remain open.

1. **Follow one stock human squad within one world.** Use a disposable
   Cordon worker, select an existing living generic stalker squad with no
   story ID, and record its group/member IDs, group GVID, LVID, level,
   online status, stock sections, health and ALife-controlled inventory.
   Record callbacks and reconcile them against the global CSE registry at
   a bounded cadence. Keep callback work to observations and defer
   mutations to a known safe update phase outside the iteration. Check
   one forced `TeleportSquad` to the Garbage side of a verified graph
   edge, then a separate ordinary smart-terrain task that crosses the
   graph. Expect a foreign-level CSE while the Cordon actor stays put.
2. **Load Garbage in that same saved world.** The native
   `M_CHANGE_LEVEL` path temporarily writes the destination actor
   location into a complete autosave, restores the old in-memory
   position, and reconnects to load the destination. Use this as the
   integration control. A disposable harness has to rebind ZoneM's
   level guard and the connector to the new level, and must distinguish
   the native transition autosave from ZoneM's committed generation.
   Confirm the same members become real game objects in Garbage, their
   selected state survives save/restart, and a return to Cordon keeps
   one set of identities. Stock's pre-change hook can clear old bodies,
   so inventory and corpse claims need a separate proof. This path
   provides stock one-world behavior for a group moving together with
   the active map. It supports one online level at a time.
   [Native level-change save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175-L265) · [Client reconnect](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_messages.cpp#L307-L331) · Stock pre-change hook, lines 1320–1354 (`_g.script`)
3. **For concurrent maps, prototype a deliberately narrow native import.**
   Start with one tagged, generic living stalker squad. A stock factory
   like `SIMBOARD:create_squad` runs `create_npc` and assigns a smart
   terrain, and engine `create` initializes grants and runs spawn hooks.
   These are normal new-object operations. They cannot replay exact
   membership, condition, ammo, health or saved relations without an
   explicit import contract. `create_on_level` only constructs an
   object from a section and placement. Stock `utils_stpk` exposes
   class-specific state packet readers/writers which can help test
   individual fields. The creature binding exposes a health getter.
   Restoring health offline needs a verified class-state operation.
   The `create(..., false)` / `register` pair permits packet editing
   for an item with an online parent. It still registers parentless
   objects and items with offline parents on creation, so it cannot
   stage a whole squad without activation. A full packet embeds process-local references
   and assumes engine save/load registration order. In particular the
   stock squad packet keeps current target, respawn point and smart
   terrain IDs, and the base group packet keeps member IDs. Do not
   inject an opaque packet or a whole-world save into a running second
   worker. A minimal import should resolve a verified destination
   smart by name and vertex, create exactly the selected members,
   remap parent/group/smart references, prevent or reconcile default
   gear and spawn-count side effects, and verify the field-by-field
   readback. Defer dead members, claimed corpses, story squads,
   companions, scheduled tasks and unknown inventory fields until
   they have explicit semantics.
   [Deferred registration limits](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L217-L238) · [Registration helper](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L463-L485) · [Creation bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L241-L282) · [Spawn initialization](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_base.cpp#L98-L141) · [Creature Lua API](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrserver_objects_alife_monsters_script3.cpp#L72-L83) · Stock squad factory, lines 131–154 (`sim_board.script`) · Stock squad fields, lines 925–998 (`sim_squad_scripted.script`) · Stock class packet helpers, lines 397–424 and 614–678 (`utils_stpk.script`)
4. **Fence both simulation and publication before enabling handoff.**
   Extend the durable ownership pattern from `src/migration.mjs` for
   dynamic group and member IDs. The current gate handles catalogued
   story publication and queued commands. It cannot stop a native
   shadow from influencing stock AI in a separate world. For one
   allowlisted squad, drain already-issued combat/loot work, durably
   stage the export under an owner revision, quiesce the source, and
   stage a hidden destination import. Confirm destination readback and
   a committed native checkpoint, then confirm durable source
   suppression and change ownership. Poll the native result of source
   removal: online `release` sends a destroy event, stock safe release
   waits for the binder to disappear, and stock squad unregister
   touches smart and respawn bookkeeping. Identify a recreated source
   by the durable handoff data during recovery. The server should keep
   both publications fenced until it has reconciled both worker
   saves. Restart tests must cover an interruption after each durable
   step, an unavailable destination, duplicate imports, stale mailbox
   replies and a round trip. Require one owned group and one item
   history at every recovered boundary.
   [Existing lease and restart contract](migration.md#transfer-and-restart) · [Native release](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L344-L366) · Stock release queue, lines 13–46 (`safe_release_manager.script`) · Stock squad unregister, lines 1015–1032 (`sim_squad_scripted.script`)

Avoid copying a single committed world to two running workers as a
synchronization scheme. They would resume independent schedulers and script
registries from the same starting point, then diverge. A longer-term
architectural option is one global offline scheduler with one online
authority per active map. The pinned engine assumes one current level
registry and level graph, so supporting both in one process would require
engine work beyond changing a switch-distance or worker-start setting.

## Scope and verification

Engine links identify the checked commit
`5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. The stock-script links point to
extracted files in this checkout's ignored `.local/unpacker` directory.
The stock graph check read the pinned bytes under `.local/mapdata8`.
The audit establishes source behavior and stock graph adjacency. It does
not demonstrate live native squad migration, exact foreign-world import or
a synchronized multi-worker run.

```powershell
node --test test/population.test.mjs test/migration.test.mjs test/zones.test.mjs test/portals.test.mjs test/worker.test.mjs
```

All 52 tests passed. They cover current publication fencing, worker save
fixtures, portal validation and zone ownership, with no game launch.
