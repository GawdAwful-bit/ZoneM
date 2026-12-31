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

Call `allowsMovement` on the last accepted pose and the proposed pose. It accepts segments up to the current 16 m movement-budget ceiling and rejects positions outside the collision bounds, with a small boundary tolerance and 2 m of overhead clearance. The indexed check traces a waist-height segment against steep static triangles. It gives both ends a small contact margin and permits in-bounds stationary or nearly vertical movement. It does not require a player position on the AI graph. Keep the existing movement speed and sequence checks, and use the last accepted pose for corrections.

`clearShot` uses the supplied endpoint heights and a range limit of 120 m. Shots test every nondegenerate static triangle, including floors, roofs and slopes. An intermediate surface blocks fire in either direction. Contact limited to the origin or destination is permitted. Vertical shots use the same intersection check. Movement and fire share level and endpoint validation. Each spatial tile stores wall candidates first, so movement skips the additional surfaces. The ray visits the portion of each tile column between its entry and exit points.

The stock loader indexed all 24 surface maps in the local catalogue. A vertical shot at the Cordon military checkpoint was blocked both ways between levels. A deterministic 12,000-query comparison in Cordon agreed with the same triangle tests scanning each segment's full bounding rectangle. In a local 600-ray sweep around the checkpoint, average query time fell from 1.40 to 0.20 ms. Both measurements used 105 m rays and the new all-surface filter. This microbenchmark does not establish a player limit.

The graph preserves stacked height layers and directed adjacency. Its reader excludes links whose target is outside the adjacent cell. The collision check does not simulate actor volume, materials, doors, or dynamic obstacles. Narrow gaps, crouching and fast vertical moves can differ from engine collision. Use gameplay traces to evaluate false rejections before relying on this check beyond the Cordon playtest.

Run `node --test test/geometry.test.mjs` for tests built from synthetic files.

## Bush collision

Both [original PvP](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrPhysics/PHCharacter.cpp#L192) and [xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrPhysics/PHCharacter.cpp#L184) skip passable material contacts in character physics. [Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_load.cpp#L223) translates raw static surface IDs at load time. Stock Anomaly 1.5.3 gamemtl.xr from files.db0 marks ID 37 (bush) and 95 (bush_sux) passable and 39 (tree_trunk) solid. The server uses raw IDs before remapping. This assumes stock materials.

Use `allowsMovement` for player motion. It excludes those two foliage surfaces, as does the dedicated server's capsule check. Sight, interactions, speed limits and shots keep their previous rules. Clearance audit mode can record a warning without rejecting movement. The separate waist-height test previously blocked the same bush even in audit mode.

With `ZONEM_CORDON_GEOMETRY` set to the extracted Cordon geometry folder, run `node --test test/geometry.test.mjs`. A grid near Rookie Village produced 227 blocked half-metre segments with the original rule. The movement check now accepts 99 of them in both directions. All 99 continue to block the corresponding static shot trace. This map test reproduces the collision mechanism without recording the player's precise path.
