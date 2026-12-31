# Optional per-zone movement geometry

Use `geometryDir` for Cordon and `garbageGeometryDir` for Garbage. Both settings are optional. Each directory must contain the matching level.ai and level.cform pair.

The server can load `level.ai` and `level.cform` from a local extraction of an Anomaly 1.5.3 level archive. Use `db/levels/level_l01_escape.db0` for Cordon and `db/levels/level_l02_garbage.db0` for Garbage. Keep a separate folder for each zone with both files from the same archive and game build. Keep these folders outside the source tree and release package.

Set `geometryDir=geometry` in `server.cfg` and put both extracted files directly in the server's `geometry` subfolder. Leave the value empty to disable the experimental check. A missing or invalid configured file stops startup. The two-client harness accepts `--geometry <folder>`.

Use Anomaly's bundled converter twice per archive, selecting one file per pass. Its `-flt` argument accepts a filename substring. Use the extracted `levels/<level>` subfolder as the geometry folder.

```powershell
$converter = '.\Anomaly\tools\converter.exe'
$level = 'l02_garbage'
$archive = ".\Anomaly\db\levels\level_$level.db0"
$output = ".\zone-geometry\$level"
& $converter -unpack -xdb $archive -flt level.ai -dir $output
& $converter -unpack -xdb $archive -flt level.cform -dir $output
```

`loadGeometry(folder, level = 'l01_escape')` in `src/geometry.mjs` synchronously loads and indexes a zone once at startup. It returns `allows(from, to)` for movement, `clearShot(from, to)` for sight, and `nearestNode(position)` and `stats` for graph diagnostics. Select the instance using the actor's last server-accepted level. Movement and sight endpoints contain `x`, `y` and `z`. Each endpoint that includes a `level` must match the instance. Untagged poses still work. `nearestNode` uses coordinates on the selected instance's graph.

The loader checks that `level` is a canonical lowercase engine map label and validates the geometry file formats. The binary inputs do not identify their map by name, so the operator must pair each folder with its source level.

Call `allows` on the last accepted pose and the proposed pose. It accepts segments up to the current 16 m movement-budget ceiling and rejects positions outside the collision bounds, with a small boundary tolerance and 2 m of overhead clearance. The indexed check traces a waist-height segment against steep static triangles. It gives both ends a small contact margin and permits in-bounds stationary or nearly vertical movement. It does not require a player position on the AI graph. Keep the existing movement speed and sequence checks, and use the last accepted pose for corrections.

`clearShot` uses the supplied endpoint heights and a range limit of 120 m. Shots test every nondegenerate static triangle, including floors, roofs and slopes. An intermediate surface blocks fire in either direction. Contact limited to the origin or destination is permitted. Vertical shots use the same intersection check. Movement and fire share level and endpoint validation. Each spatial tile stores wall candidates first, so movement skips the additional surfaces. The ray visits the portion of each tile column between its entry and exit points.

The stock loader indexed all 24 surface maps in the local catalogue. A vertical shot at the Cordon military checkpoint was blocked both ways between levels. A deterministic 12,000-query comparison in Cordon agreed with the same triangle tests scanning each segment's full bounding rectangle. In a local 600-ray sweep around the checkpoint, average query time fell from 1.40 to 0.20 ms. Both measurements used 105 m rays and the new all-surface filter. This microbenchmark does not establish a player limit.

The graph preserves stacked height layers and directed adjacency. Its reader excludes links whose target is outside the adjacent cell. The collision check does not simulate actor volume, materials, doors, or dynamic obstacles. Narrow gaps, crouching and fast vertical moves can differ from engine collision. Use gameplay traces to evaluate false rejections before relying on this check beyond the Cordon playtest.

Run `node --test test/geometry.test.mjs` for tests built from synthetic files.
