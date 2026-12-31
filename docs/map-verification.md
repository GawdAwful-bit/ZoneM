# Host-only map verification

Run this check on Windows with Node.js 24, DX11 and a desktop session. Start from a verified launcher `Game` folder with the matching Monolith build. Close any running session before copying that folder.

Extract the stock portal inputs into one folder following the [portal catalogue instructions](portals.md). The harness expects `spawns/all.spawn` and `configs/sr_teleport_sections.ltx` beneath it. The stock hashes are checked before any game process starts.

```powershell
node harness/maps.mjs --game D:/ZoneM/Game --work D:/Test/maps-run-1 --portal-dir D:/ZoneM-data/portals
```

The default run checks Cordon and Garbage. Add `--expanded` to include Darkscape and Agroprom.

```powershell
node harness/maps.mjs --expanded --game D:/ZoneM/Game --work D:/Test/maps-expanded-1 --portal-dir D:/ZoneM-data/portals
```

Choose a new `--work` directory outside `Game`, with an existing parent. The harness provisions a disposable game copy for each selected map and checks that each worker has its own folder and process ID. It keeps their files and engine logs for inspection. Every worker starts with save persistence disabled. No launcher clients or multiplayer listener are started. Keep the disposable copies local. The provisioner may hard-link large stock archives on the same volume.

Use `--geometry` and `--garbage-geometry` to supply geometry folders explicitly. Expanded mode also accepts `--darkscape-geometry` and `--agroprom-geometry`. Each folder contains the corresponding `level.ai` and `level.cform`. Without an override, the harness looks in `<portal-dir>/levels/<engine-level>` for each selected map. The engine levels are `l01_escape`, `l02_garbage`, `k01_darkscape`, and `l03_agroprom`. An absent pair in a default folder is reported as skipped. A supplied folder must contain both valid files. [Geometry extraction](geometry.md)

## Evidence in the report

- **Catalogue.** The default run checks four directed Cordon–Garbage routes. Expanded mode checks ten directed routes, including one Cordon–Darkscape crossing and two Garbage–Agroprom crossings in each direction. Every route must accept its stock handoff, return the stored destination with vertex IDs, and reject a remote position.
- **Native readiness.** Each worker publishes a complete snapshot accepted by the production simulation adapter. The worker Lua gate checks the engine's current map and native actor before publishing. The harness also requires a living native population row and reports the elapsed startup time and first stalker and mutant counts.
- **Zero-player residency.** All selected workers stay running and publish at least three new snapshots while the harness keeps zero player connections. A second zone lookup returns each original simulation. The default wait is 10 seconds and can be changed with `--idle-ms` (minimum 5 seconds). The readiness timeout after process launch is 120 seconds per map by default and can be changed with `--timeout-ms`.
- **Arrival geometry.** With local geometry loaded, each stock arrival must be in bounds and permit at least one 0.25 m cardinal step. The report names the passing directions and records the nearest AI node for diagnostics. A step tagged with the other map must be rejected.
- **Shutdown.** The harness requests the normal stop for each worker, checks exit code zero and lock removal, and reports the duration. Startup and observation failures also attempt cleanup.

One versioned JSON report goes to stdout. The command exits nonzero when a required check fails. The run demonstrates fresh native populations and zero-player residency. Client travel, the worker actor's exact spawn coordinates, and residency after the last real client disconnect require separate live checks.

For a catalogue and geometry check without starting workers, use `--offline` in place of `--game` and `--work`.

```powershell
node harness/maps.mjs --offline --portal-dir D:/ZoneM-data/portals
node harness/maps.mjs --expanded --offline --portal-dir D:/ZoneM-data/portals
```

## Local Windows results

A 2026-12-30 run on the pinned build validated all four Cordon and Garbage routes against both navigation graphs and collision files. With zero players, the two workers advanced by 40 and 34 observed frames in roughly ten seconds. The last Cordon observation contained 30 stalkers and 19 mutants. Garbage had 26 stalkers and 17 mutants. Both workers shut down cleanly. These counts are samples of separate native worlds.

The expanded offline check found all ten expected directed routes. The navigation and collision checks passed for all four maps. Separate live startup checks observed 24 stalkers and 15 mutants in Agroprom and 19 stalkers and 17 mutants in Darkscape. Counts vary between new games.
