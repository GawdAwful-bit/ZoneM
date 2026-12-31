# Multiplayer references for world authority

Neither pinned reference runs independent online maps inside one coherent
ALife session. The original X-Ray PvP path runs one match on one map.
xrRazom retains one authoritative ALife host and lets players disperse
within the host's current level. Its native ALife registry still owns
offline NPCs across the world. When a player initiates cross-level travel,
the host takes the party through its own level transition. ZoneM's
separate resident map workers solve a different problem. Each holds an
independent copy of the ALife registry.

## Original X-Ray PvP

- **Players and replication.** `game_sv_mp::CheckPlayerMapName` checks a
  joining client's map against `Level().name()`.
  `game_sv_GameState::net_Export_State` sends the match phase, round,
  player records and time. `xrServer::MakeUpdatePackets` serializes
  relevant, ready CSEs by ID from one server entity table and broadcasts
  the updates. The packet importer accepts updates from the local client.
  `CActorMP::OnEvent` handles actor events inside the loaded game's
  ordinary object model. [Admission and map name](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L416-L443) · [Match state](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L292-L338) · [Entity broadcast](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L284-L337) · [Update import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_update.cpp#L7-L49) · [Actor events](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client.cpp#L21-L36)
- **Match map changes and ownership.** `M_CHANGE_LEVEL_GAME` broadcasts
  a match change and the client reconnects. Match destruction checks the
  event sender against the CSE owner. The disconnect path calls
  `PerformMigration` when it tries to reassign client-owned entities
  in the current table, but the pinned implementation returns
  immediately and its proposed deactivate/activate messages are
  commented out. The client cases are `NODEFAULT` placeholders.
  The base match save handler is empty. The native ALife simulator is
  constructed by the separate single-player `/alife` path.
  [Match change dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L584-L588) · [Client transition and placeholders](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L262-L271) · [Reconnect on match change](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L364-L373) · [Destroy ownership check](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_destroy.cpp#L41-L63) · [Disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_CL_disconnect.cpp#L28-L51) · [Migration stub](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_perform_migration.cpp#L4-L28) · [Base save handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L695-L711) · [Single-player creation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_single.cpp#L26-L36)

**ZoneM decision.** Keep the rule that a server table determines who
can act on an observed entity. The PvP packet names and the stubbed
migration function offer no map-worker or save-transfer implementation
to reuse. ZoneM player travel continues to release and retain its own
worker slots.

## xrRazom

- **Players can spread within the loaded level.** `CXrrPeerAvatar`
  clears `M_SPAWN_OBJECT_ASPLAYER` so a peer body does not become the
  local or ALife actor. The host's `xrr_nearest_actor_distance` takes
  the minimum of host-actor distance and the cached peer view
  distances. The ordinary creature and squad switch decisions use
  this helper, while `CALifeSwitchManager::add_online` still checks the
  CSE's graph level against the loaded registry. This widens the
  host's simulation bubble on its active map.
  [Peer avatar spawn](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L43-L60) · [Peer anchors](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp#L29-L72) · [Creature switching](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_dynamic_object.cpp#L148-L202) · [Squad switching](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_online_offline_group.cpp#L260-L345) · [Level assertion](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_switch_manager.cpp#L47-L60)
- **Travel follows the host.** The peer interceptor sends
  `PEER_LEVEL_REQUEST` and suppresses its local transition. The host
  rejects while another transition is pending or a character-bearing
  peer is loading, checks the graph vertex ID, and injects its own
  `M_CHANGE_LEVEL`. `on_host_level_change` sends `LOAD_LEVEL` to
  character-bearing peers and clears their ready flags. The receiver
  normally uses native `ChangeLevel` for a cross-map transition or a
  fresh rejoin for a save load. The host tries to redirect a
  `CLIENT_READY` from a wrong map up to three times when it has a
  character record. After that it can handle the message as-is.
  That fallback is not an implementation of persistent split-map play.
  [Peer interception](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L220-L256) · [Host request validation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L1153-L1200) · [Host fan-out](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L656-L706) · [Peer reload](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L666-L737) · [Wrong-map ready](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L1082-L1130)
- **Offline squads are host facts.** `XrrSquadSync` walks the host's
  ALife registry for squad position, commander, membership signature,
  and game vertex. That can represent a group on another map.
  Its live creature row path drops a row on a different level and
  adopts a held record only if the section and applicable story
  identity agree. Peer squad rows link host-listed members to peer
  mirrors, pin the group against switching and set `flCanSave=false`.
  The host's global world cut comes from the native registry's
  save-shaped walk, with live creatures and squads excluded from
  that cut because their own channels build them. It does not
  transfer simulation authority to a peer or to another map server.
  [Global squad scan](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_sync.cpp#L225-L285) · [Creature admission and identity](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_spawn.cpp#L617-L650) · [Pinned squad mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_squad_rows.cpp#L124-L200) · [Cut root filter](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_world_rows.cpp#L126-L141) · [World cut](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_world_rows.cpp#L425-L447)
- **A coherent save derives from one host.** The native save saves the
  host's ALife state. The xrRazom save hook writes the corresponding
  `.xrr_peers` sidecar with peer character data, including last level,
  position and equipment. A selected save restores that record and
  rebuilds ID reservations after the engine restores ALife IDs.
  An ordinary transition can keep the live PeerDb across the native
  reload so newer departing-peer reports survive. The code writes the
  sidecar separately from the native save. This is evidence of paired
  host save state, not of an atomic commit over several worlds.
  [Save hook](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L998-L1041) · [Sidecar write](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_db.cpp#L264-L331) · [Sidecar load and transition exception](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L929-L960)

**ZoneM decision.** Preserve the distinction between offline world facts
and online authority. Adopt the principle that a contradicted identity
cannot drive live replication or actions. xrRazom can replace a stale
mirror when it knows the host owns the incoming identity. ZoneM's
independent native worlds lack that confirmation, so its publication
gate withholds contested audited identities while retaining the durable
owner. No xrRazom code is incorporated.

## ZoneM integration and test evidence

Pinned Monolith constructs one current-level registry from the actor's
game vertex and asserts that online CSEs belong to that level. Its save
walk captures the global registry of that one simulator. ZoneM player
travel validates portal arrivals and retains the destination worker before
switching a session. It is already possible for players to occupy separate
resident maps because those workers run separate worlds. The [native
squad experiment](squad-world.md#activating-a-relocated-squad) demonstrates
relocation and online/offline changes within one Monolith save. The
existing [story lease](migration.md#transfer-and-restart) controls
publication and queued actions via the real population connector. It has
no native export/import controller.
[Monolith level selection](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_graph_registry.cpp#L60-L95) · [Monolith native save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_storage_manager.cpp#L82-L90) · [ZoneM player travel](../src/server.mjs) · [ZoneM connector](../src/simulation.mjs)

The narrow change in [the existing gate](../src/migration.mjs) counts
claims to each audited story identity before rejecting rows with
contradictory or unknown alias evidence. A contradictory claim can no
longer leave a second row with a known audited alias appearing
uncontested in the same complete worker frame. When both aliases on one
row agree, they count as one claim. The filter is local to each frame
and worker. Withholding a row keeps the SQLite owner and revision intact.
Unrelated rows continue to publish and references to the withheld row
are cleared.

```powershell
node --test test/migration.test.mjs test/population.test.mjs test/zones.test.mjs
```

The connector fixture uses separate Cordon and Garbage mailboxes. It
shows that a non-owning worker's conflicting frame does not affect the
owner, and that after a simulated lease commit the destination still
withholds conflicting evidence until a clean frame arrives. Unit checks
cover two known aliases on one row and contradictory aliases on competing
rows. These are fixture tests of the authority gate. Native transfer
between separate workers and a coherent checkpoint across their worlds
remain unverified.

For a native transfer trial, the next prerequisite is an explicit tagged
export/import contract with verified source suppression and a durable
destination checkpoint. The existing lease can fence both endpoints while
those native steps reconcile. The [ALife audit](alife-audit.md) records
the limits of the stock object and squad APIs.

## Authenticated scene authority through a handoff

The pinned PvP server checks sender ownership on object destruction and
ammo transfer. Its hit path queues a match event, resolves the source
from current match state and broadcasts the result. ZoneM keeps the
worker scene as the authority for the target of a hit. A TCP client's
action may carry a muzzle ray or corpse token, and neither alone
establishes that the native actor still has the same authority.
[PvP event ownership and hit dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L104-L141) · [PvP delayed hit handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757-L776)

xrRazom checks that a hit sender owns the connection identity and resolves
its proxy and target on the host's live level. Peer offline handling
discards pending mirror setup and queued creature spawn work, so stale
work cannot apply to a later object that reuses the ID. ZoneM uses its
existing owner revision for the same lifetime boundary across independent
workers. No wire change or upstream code reuse was needed.
[xrRazom live hit routing](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L116-L157) · [xrRazom offline invalidation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_alife.cpp#L68-L109)

The managed dedicated server passes one WAL-backed registry to all of its
native simulation connectors. The registry now remembers which audited
actors each attached worker last published. If an actor drops out of a
complete frame or returns under a different local ID, readmission from
that same ownership revision advances the revision first. Ordinary
continuous frames retain their revision. An ownership change or cancelled
lease already advances the revision at lease start. The existing scene
and connector then reject old hit contacts and corpse tokens using their
existing revision checks. Already dispatched worker operations are
outside this fence. [Dedicated wiring](../dedicated/server.mjs) · [Ownership registry](../src/migration.mjs) · [Worker action routing](../src/simulation.mjs)

A real loopback client authenticated once, received the source view, and
held a shot intent while the test drove the trusted transfer API. The
fixture uses two independent native mailboxes with competing observations.
It checks the pending-lease view, cleared target links, clean destination
publication, a round-trip ownership revision, and a queued hit after
source ownership loss. A separate conflict in the same fixture withdrew
Wolf and then let him reappear under the same worker ID. Before the fix,
magazine confirmation published a hit for the earlier contact on that
new publication. The updated fixture also checks a retained corpse token
across a withdrawal before the client polls again. Fresh hits and
inspections still reach the current worker. The client travels to Garbage
and reconnects with the same persisted character and world identity.
[Loopback regression](../test/migration-live.test.mjs)

```powershell
node --test test/migration-live.test.mjs test/migration.test.mjs test/population.test.mjs test/zones.test.mjs
```

All 33 tests passed. The fixture exercises the production client message
handlers and action mailbox routing with synthetic native observations.
The trusted ownership transitions are driven by the fixture. There is
still no automatic native cross-worker migration controller.
