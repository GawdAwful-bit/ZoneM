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
- [x] Smooth position and heading updates, interpolate across the heading wrap and expire stale models. [Renderer tests](test/pair.test.mjs)
- [ ] Exercise duplicates, re-entry, identity reuse, reconnects and map changes in real clients.
- [x] Add movement-driven walk, run and idle cycles with [renderer tests](test/renderer.test.mjs). Confirm visual quality during player testing.
- [ ] Bind individual models, stance, equipment and weapon state. Confirm remote representations cannot independently fight, talk, loot, alter saves or block simulation. Test large crowds and define visual budgets.

## 1B. Installation and server browser · playtest

The [two-player Cordon playtest](docs/playtest.md) is limited to movement, visibility and connectivity. Its Windows package passed all 29 local checks, including walk, run and idle transitions and recovery from a server restart. The next check requires an external player. Public discovery is covered in milestone 1C.

- [x] Build a [Windows dedicated server ZIP](docs/dedicated.md) with a bundled runtime, start script, validated `server.cfg`, account and TLS settings, module list, persistent database, logs and a generated private loopback invite. [Startup tests](test/dedicated.test.mjs)
- [x] Build a [Windows launcher](docs/launcher.md) with drag and drop for a verified Anomaly 1.5.3 installation or the official full archive. Stage the game, Monolith MT and ZoneM inside its directory. [Installer tests](test/installer.test.mjs)
- [x] List saved private invitations with ping and population and keep game files out of the launcher ZIP.
- [x] Generate TLS certificates and private invites for local and forwarded addresses, with a separate optional Windows Firewall helper. [Provisioning tests](test/provision.test.mjs)
- [ ] Add tick, visibility and access policy settings, map and backup management.
- [x] Show compatibility and map, preflight credentials and automatically start fresh Cordon sessions from **Join server**. Check loopback TLS, two independent launcher installations and server restart recovery. [Playtest harness](harness/playtest.mjs)
- [ ] Add per-server content manifests.
- [ ] Test interrupted game installation recovery and version mismatches. Keep game archives, credentials, settings and saves out of distribution.
- [x] Run two independent archive imports with the packaged bridges and server core on one PC. Both fresh DX11 clients passed all 19 [paired checks](docs/pair-setup.md#verified-package-run).
- [ ] Verify two clean PCs joining a separately installed server through the launcher without editing files or using developer tools.

## 1C. Official browser and persistent identities · v0.3 playtest

- [x] Deploy the [official HTTPS directory](docs/master.md) on Cloudflare Workers with a SQLite Durable Object. Support a standalone master for other communities. Verify live list and challenge responses and test signed registration, invalid proofs, removal and 60-second expiry with the [local Worker harness](harness/directory.mjs).
- [x] Add opt-in listings, unlisted direct connections, passwords, favorites, history and private invites. Keep server publishing off by default. [Browser tests](test/browser.test.mjs)
- [x] Persist a player signing key across launcher moves and renames. Authenticate each profile against its TLS session. [Protocol](docs/protocol.md)
- [x] Pass all 32 checks in the [two-client discovery run](docs/playtest.md) with packaged DX11 clients, isolated identities and a local directory. Verify bidirectional motion, departure, restart recovery and server removal.
- [x] Verify a signed full-package upgrade from the v0.2 ZIP against the [published v0.3 prerelease](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.3.0-playtest.1), including the WPF restart, both installed scripts and preservation of test saves, invites and profile data. Run `node harness/update.mjs path/to/older-launcher.zip --github` on Windows to repeat against GitHub, or omit the flag for local signed artifacts. [Update harness](harness/update.mjs) and [rollback tests](test/swap.test.mjs)
- [ ] Test a consenting public game host from a separate internet connection. Verify reachability, login, removal, sustained directory usage and rate limits. Test the update flow on a second PC.
- [ ] Add identity backup and recovery UI. Persisting identities alone does not save characters or world state.

## 2. Authoritative sessions and movement · active

- [x] Check a shared build identifier and map, assign starting positions, reject impossible movement and resume the same character after a short network interruption. [Session checks](test/playtest.test.mjs)
- [ ] Validate actual engine and content versions, add revocation and persist stable character IDs between server restarts.
- [ ] Expand server authority beyond Cordon spawn and speed checks to collision, level portals and movement prediction. Handle predictions, teleports, death, respawn and reconnect without duplicate actors.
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
