# Cross-map ownership of stock story NPCs

`src/migration.mjs` is the managed simulation publication gate for a single ZoneM
server with several native ALife workers. It assigns one durable owning
map to each audited story NPC. A handoff lease temporarily suppresses
publication from both maps while the controller reconciles native state.
The worker emits story evidence and the simulation connector can apply
the registry to snapshots, combat and corpse loot. Native actor transfer
remains separate work.

## Identity evidence

- The engine stores numeric `CSE_ALifeObject.m_story_id` in the object
  packet and exposes it read-only in Lua. `alife():story_object(id)`
  resolves the ID in that simulation's story registry. Read the ID from
  the stalker's CSE, exclude `INVALID_STORY_ID` (`0xffffffff`) and the
  stock config's `65535` Invalid entry, and verify that the reverse lookup
  returns that CSE's current `id`. Each ALife simulation constructs its
  own story registry, so this check establishes identity within the worker.
  [Object packets](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrServerEntities/xrServer_Objects_ALife.cpp#L418-L507)
  [Lua binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrServerEntities/xrServer_Objects_ALife_script.cpp#L45-L65)
  [Story lookup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_script.cpp#L83-L86)
  [Registry ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_base.cpp#L79-L92).
- Stock scripts also register string story IDs. `axr_main.script:362–370`
  calls `story_objects.check_spawn_ini_for_story_id` on CSE registration.
  `story_objects.script:7–52` reads authored `[story_object]` spawn data or
  the CSE section's `story_id`. `_g.script:2692–2698` provides
  `get_object_story_id(id)` and `get_story_object_id(name)`. Require the two
  lookups to agree. For example, Wolf's section and actor story ID are
  both `esc_2_12_stalker_wolf` in extracted stock
  `configs/creatures/spawn_sections_escape.ltx:8–13`. The squad has a
  separate story ID and is assigned to the Cordon smart terrain in
  `configs/misc/squad_descr/squad_descr_escape.ltx:9–14`. The catalogue
  entry uses the **actor** ID and `home: 'l01_escape'`. Fanatic
  (`esc_2_12_stalker_fanat`) and `devushka` have matching actor section
  and script IDs and Cordon assignments in `spawn_sections_escape.ltx:15–20,36–41`
  and `configs/misc/simulation.ltx:292–295`. The Cordon loner mechanic
  (`esc_smart_terrain_5_7_loner_mechanic_stalker`) has the same form in
  `spawn_sections_escape.ltx:29–34` and `simulation.ltx:326–327`.
  Nimble's squad targets the Zaton stalker base in
  `squad_descr_escape.ltx:1–7`. Verify configured map ownership from
  spawn data and squad placement before seeding a catalogue.
- The current `e…` mailbox key can be restored with the same CSE from
  that worker's save. It has a worker epoch and is allocated from a local
  engine ID. Keep it for native combat and corpse lookup. The engine
  allocates `CSE_Abstract.ID` independently, and `m_tSpawnID` tracks spawn
  graph provenance. `alife():spawn_id(spawn_story_id)` resolves an
  authored spawn record. An authored record is not proof of one current
  individual and clones can inherit spawn provenance. This first gate
  accepts verified story identities only. Dynamic IDs, names, sections
  alone, coordinates and squad membership cannot establish identity.
  [Object and spawn allocation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_base.cpp#L105-L222)
  [Spawn lookup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_script.cpp#L336-L343).

## Worker frame extension

`dedicated/zonem_host.script` writes story evidence in the last token of a
row, after the optional legacy event token. Both IDs must resolve back to
the observed CSE, and its section must match the online object. Either
field can be absent (`-`). The worker omits the token if both are absent.

```text
n e12_1234 1 2 3 0 1 s esc_2_12_stalker_wolf actors/stalker - story=-:esc_2_12_stalker_wolf
n e13_5678 4 5 6 0 1 s example_section actors/stalker actor 2:3:wpn_pm story=70000:-
```

`70000` is a format example. The reader accepts old frames and rows with
or without this suffix in the same frame. Update the reader together
with, or ahead of, the worker. The story fields remain internal to the
host and are stripped when producing scene rows. The token changes
neither the sequence header and final `END` marker nor the worker's
local `id` and `target` used for native actions.

## Integration with population snapshots

Open `openStoryWorld(databasePath)` once before starting workers, using
the **same path** as the server's world store. It returns `{ close,
registry }` and owns a separate SQLite connection in WAL mode. It seeds
the audited [stock catalogue](story-catalogue.md), including Wolf, Fanatic, Devushka and the Cordon loner mechanic, then
preserves their owner, revision and any active lease across restart. The
catalogue is checked against persisted rows. Additions seed new ownership rows in the same transaction. Removed or altered identities require migration.

After the worker starts and clears its old mailboxes, call
`connectSimulation(dir, level, { npcCombat, registry })`. The connector
registers the active worker handle, passes both registry hooks to
`createPopulation`, and exposes `simulation.workerHandle` for future
handoff control. Close each connector with `simulation.close()` when
retiring its worker, then call `storyWorld.close()` after stopping all
connectors. Attaching a replacement fences its predecessor. A connector
created without a registry keeps the ordinary population and command path.

Projection receives the complete validated frame before spatial indexing.
An incomplete, stale or malformed frame leaves the snapshot and expiry
alone and never calls the hook. With ownership enabled, untagged dynamic
rows stay worker-local. Uncatalogued actors remain visible under local native IDs. Ambiguous claims on known sections or story IDs and duplicate observations from non-owning maps are suppressed.

`get` returns the exact projected row with `storyKey` and
`migrationRevision`. `view` filters fenced rows, clears fenced target
references and omits internal identity fields. The connector records the
target's authority when it queues a hit or corpse command and checks it
again before publishing to `commands.txt`. A new revision cannot revive
old queued work or stale inspection tokens, even if the worker `id`
stays the same. Mailbox commands still use the native worker `id`.

## Transfer and restart

`beginTransfer(sourceHandle, key, expectedRevision, destination)`
atomically fences the source's prior revision and returns a lease ID. The
destination cannot publish while that lease is pending. The connector
discards fenced queued work. Drain already-published mailbox commands
before native export. A claim already sent can have consumed an item, so
its verified reply still settles to the original recipient.
Run a verified native transfer and confirm a durable destination state
and a fenced source before calling `commitTransfer(destinationHandle,
lease.id)`. This changes the owner in one SQLite update. A revision still
fences cached rows after a round trip to the original map.

`cancelTransfer(sourceHandle, lease.id)` is for a verified rollback. Only
call it after reconciling the source state and discarding any destination
import. Both terminal operations reject stale worker handles and consumed
leases. Use `pending()` after restart to inspect the durable journal.
Pending leases require explicit reconciliation and never time out into a
new owner. Reattach workers and ingest fresh snapshots after restarting.

This gate protects server publication and queued action routing for
connectors using the registry.
Separate stock worlds can still run their own offline or online copies.
The lease records ownership, destination and revision. The native
handoff must separately preserve the object, stock script state, squad
state, health, inventory and death state. No native import, stock actor
removal, or automatic migration is enabled by this module.

`node --test test/population.test.mjs test/migration.test.mjs` checks
mocked Lua readout, legacy and tagged frames, partial-frame rejection,
registry projection and target fencing, durable ownership on the same
WAL database as the world store, and stale hit and loot commands through
the actual connector. It runs without Anomaly.

## Dynamic identity across worker starts

On main, the dedicated controller assigns each new worker process its own 96-bit random prefix in worker-epoch.txt. Lua retains the decimal text exactly, then appends the prior mailbox sequence and a local counter. Two cold starts can share the same engine ID, timestamp and counter without allocating the same new actor key. A validated existing zonem_entity in native server storage still takes precedence. The legacy unseeded path is for older controllers and does not isolate simultaneous cold starts.

The Lua regression holds the clock constant, changes only the final digit of the prefix and verifies independent assignments and restoration of the original saved key. A separate real Cordon run rotated two native checkpoints, lost its worker before the final save and restored the same dead stalker key. No active player stand-in was present on reload. This protects distinct lifetimes. It cannot reconcile two copies already diverging on separate workers.
