# Offline stock surface geometry

Run the batch on Windows with Node.js 24, the existing Anomaly 1.5.3 archives and converter, and the [extracted stock portal inputs](portals.md). Choose a new output directory with an existing parent. Keep the extracted geometry local.

```powershell
node harness/geometry-catalogue.mjs --output .local/stock-geometry
node harness/geometry-catalogue.mjs --output .local/core-geometry l01_escape l02_garbage l03_agroprom k01_darkscape
```

The defaults are `.local/Anomaly` for the game files and `.local/mapdata8` for the portal data. Use `--anomaly`, `--converter`, or `--portal-dir` to override the input paths. With no positional arguments the batch selects the 21 maps in the server's surface registry plus Jupiter, Zaton and Outskirts (`pripyat`). A subset checks directed routes whose endpoints are both selected. `excludedRoutes` lists surface routes with only one endpoint selected. An isolated map can pass geometry preparation with zero checked routes.

The batch streams each archive through the launcher's pinned size and SHA-256 check, then extracts `level.ai` and `level.cform`. It processes one map at a time and publishes each validated pair under `<output>/levels/<engine-level>`. Converter logs and incomplete extractions stay under `<output>/work`. A missing or invalid archive, extraction failure, or failed verification makes the command exit nonzero. The batch continues with the remaining maps and records failures in `<output>/report.json`. The same report goes to stdout.

The report includes archive and extracted file hashes, graph and collision counts, and a wall witness for each passing map. The wall witness records an in-bounds half-metre segment through the collision mesh that the production loader rejects in both directions for movement and sight. Each checked portal must resolve its stock arrival and vertex IDs, accept its handoff, reject a distant source, and stay in bounds at the prompt, handoff, native trigger and arrival. Geometry must reject foreign map tags at either endpoint, and the arrival must allow at least one 0.25 m cardinal step. The report also records nearby graph nodes and directed reachability from and back to Cordon.

On the local pinned build, 24 geometry pairs and all 71 checked surface directions passed. The four priority maps accounted for 10 of those directions. The 21 maps with directed paths both ways to Cordon matched the server's surface registry. Jupiter and Zaton had no verified return path, and Outskirts had no surface route in the production catalogue.

For a second check against the existing four-map harness, use [expanded offline mode](map-verification.md) and point its four geometry flags to the generated subfolders. The same pairs can be passed to `loadGeometry(folder, level)` for other offline checks. The server has geometry settings for Cordon, Garbage, Agroprom and Darkscape. The additional folders are inputs for future server integration and trace replay.

The batch verifies authored portal poses and static steep-triangle segments through the current [geometry loader](geometry.md). Engine-side route gates, dynamic obstacles, actor-volume sweeps, and movement prediction require separate gameplay evidence.
