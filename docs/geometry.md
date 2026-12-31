# Optional Cordon movement geometry

The server can load `level.ai` and `level.cform` from a local extraction of Anomaly 1.5.3 `db/levels/level_l01_escape.db0`. Both files must come from Cordon and the same game build. Keep them in a server-local folder outside the source tree and release package.

Set `geometryDir=geometry` in `server.cfg` and put both extracted files directly in the server's `geometry` subfolder. Leave the value empty to disable the experimental check. A missing or invalid configured file stops startup. The two-client harness accepts `--geometry <folder>`.

Use Anomaly's bundled converter on the archive twice, selecting one file per pass. Its `-flt` argument accepts a filename substring. Point `-dir` at a separate output directory and use the extracted `levels/l01_escape` folder as the geometry folder.

```powershell
$converter = '.\Anomaly\tools\converter.exe'
$archive = '.\Anomaly\db\levels\level_l01_escape.db0'
& $converter -unpack -xdb $archive -flt level.ai -dir cordon-output
& $converter -unpack -xdb $archive -flt level.cform -dir cordon-output
```

`loadGeometry(folder)` in `src/geometry.mjs` synchronously loads and indexes the files once at server startup. It returns `allows(from, to)` for movement, plus `nearestNode(position)` and `stats` for diagnostics. Poses contain `x`, `y` and `z`. If a pose includes `level`, it must be `l01_escape`.

Call `allows` on the last accepted pose and the proposed pose. It accepts segments up to the current 16 m movement-budget ceiling and rejects positions outside the collision bounds, with a small boundary tolerance and 2 m of overhead clearance. The indexed check traces a waist-height segment against steep static triangles. It gives both ends a small contact margin and permits in-bounds stationary or nearly vertical movement. It does not require a player position on the AI graph. Keep the existing movement speed and sequence checks, and use the last accepted pose for corrections.

The graph preserves stacked height layers and directed adjacency. Its reader excludes links whose target is outside the adjacent cell. The collision check does not simulate actor volume, materials, doors, or dynamic obstacles. Narrow gaps, crouching and fast vertical moves can differ from engine collision. Use gameplay traces to evaluate false rejections before relying on this check beyond the Cordon playtest.

Run `node --test test/geometry.test.mjs` for tests built from synthetic files.
