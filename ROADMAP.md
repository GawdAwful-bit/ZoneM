# ZoneM core roadmap

The release goal is a persistent, server-authoritative multiplayer world that can run without a host player's game. Housing, business management, player missions and server-specific PDA extensions stay deferred until the core passes the release gates below. Their existing prototypes stay disabled by default.

Update this file in the same change as each milestone. Link the test or report that demonstrates progress, and keep unresolved limitations visible. A single machine's bot count is a benchmark, never a published player capacity.

## 0. Foundations · baseline verified

- [x] Run a standalone server with credentials, optional TLS, spatial replication, delta updates and persistent transactions. [Protocol](docs/protocol.md)
- [x] Test the server and Lua bridge in CI and exercise a real Anomaly process against a synthetic peer. [Game harness](docs/game.md)
- [x] Establish reproducible loopback measurements, including a 512-client position-only hotspot. [Measurements](docs/load.md)

## 1. Remote players and two-client tests · active

- [x] Launch two isolated Monolith game processes and connect both to one independent server with no manual input. [Paired harness](harness/pair.mjs) checks distinct live actors, two-way observation, timeouts and cleanup.
- [x] Create a world-space character per visible remote ID using [Monolith attachments](client/gamedata/scripts/zonem_render.script). Verified movement in both directions, facing, departure and both clients' screenshots in Cordon using a common model.
- [ ] Smooth updates between server samples. Test stale data, duplicates, re-entry, identity reuse, disconnects and map changes.
- [ ] Bind model, animation, stance, equipment and weapon state. Confirm remote representations cannot independently fight, talk, loot, alter saves or block simulation. Test large crowds and define visual budgets.

## 1B. Installation and server browser · required before inviting testers

Internal automation may continue with the development harness. Do not ask the owner or friends to install a development checkout or join a playtest until all of these work on clean machines.

- [ ] Ship a portable dedicated-server directory with a start command, documented `server.cfg`, separate configuration, modules, maps, saves, logs and backups. Support bind address, advertised name, player limit, tick and visibility settings, access policy and module list. Validate on startup and keep secrets outside public listings.
- [ ] Ship a client launcher with an integrated server browser. Discover compatible servers, show population, ping, map and required content, and support private servers by direct address. Join in one action with the matching client and mods.
- [ ] Detect a valid installation under the launcher's own directory. When absent, show **Install** at the bottom. Obtain Anomaly from its official ModDB release when permitted. Support dragging the manually downloaded official archive onto the launcher if direct download is unavailable. Validate integrity and free space, extract safely inside the launcher directory, then provision the supported Monolith build and ZoneM files.
- [ ] After installation, replace that button with **Update**. Keep it disabled unless a newer compatible ZoneM release exists on GitHub. Verify release artifacts, preserve saves and settings, handle interrupted installs and support rollback. Keep third-party game archives out of ZoneM releases.
- [ ] Automate clean installation, manual archive import, no-update and update cases, failed downloads and version mismatch. Demonstrate two launcher-installed clients joining a separately installed server without editing files or running developer tools.

## 2. Authoritative sessions and movement · planned

- [ ] Negotiate protocol, engine and content versions. Reject incompatible clients before spawning. Provision, revoke and resume sessions with stable character IDs.
- [ ] Move spawn choice, movement validation, collision, level portals and correction to the server. Handle predictions, teleports, death, respawn and reconnect without duplicate actors.
- [ ] Replay identical traces under latency, jitter, disconnects and slow receivers. Bound queued traffic and measure recovery and correction error.

## 3. Shared world simulation · planned

- [ ] Pin a supported Monolith revision and define the boundary between server simulation and client rendering. Load server-side level graphs and world data independently of any connected game.
- [ ] Assign stable IDs and authoritative lifetimes to objects, NPCs, mutants, anomalies and interactables. Synchronize time, weather and level transitions.
- [ ] Partition active and offline simulation. Verify a world advances with zero clients, then reconcile late joins, cross-level migration and AI ownership without duplication.

## 4. Gameplay consistency · planned

- [ ] Implement server-owned inventory, equipment, containers, pickups, drops and transfers. Race two clients for the same item and test disconnects mid-transfer.
- [ ] Validate weapon use, ammunition, damage, hazards, healing, death and corpse state on the server. Test simultaneous hits and latency compensation.
- [ ] Synchronize world interactions, dialogue and baseline progression. Test conflicts and resynchronization after a client reload.

## 5. Persistence, operations and mod contracts · planned

- [ ] Persist characters and world snapshots with schema migrations, crash recovery and backups. Restore a populated server and verify ownership and entity counts.
- [ ] Provide administration, permissions, bans, audit logs, health metrics and graceful restarts. Test abusive traffic and resource limits.
- [ ] Version the extension API, events, configuration and content manifest. Validate dependencies and migrations with neutral test fixtures and keep the default install free of gameplay modules.

## 6. Scale and release · planned

- [ ] Measure CPU, memory, bandwidth, tick latency and client frame time across spread-out and crowded populations with real world simulation enabled. Establish an initial supported population from measured budgets.
- [ ] Automate multi-hour soak tests, mixed real and synthetic clients, map churn, network degradation and recovery from server failure. Record builds, configuration and results for repeatability.
- [ ] Publish repeatable client and dedicated-server builds, compatibility matrix, installation, upgrade, rollback and operator guides. Validate a clean install and a persistent upgrade with no optional modules.

Only after these gates pass should server-specific gameplay development resume. Keep those extensions independently selectable and releasable.
