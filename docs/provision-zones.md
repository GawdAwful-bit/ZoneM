# Provision private map workers

Use this opt-in command in an existing private dedicated server folder with a valid `server.cfg`. Close the launcher game, stop the dedicated server, and wait for its workers to exit before applying setup. Prepare stock portal inputs first. [Portal extraction](portals.md)

```powershell
.\node.exe .\provision-zones.mjs --directory 'D:\ZoneM server' --game 'D:\Launcher\Game' --portal-dir 'D:\ZoneM-data\portals' --levels k01_darkscape,l03_agroprom --dry-run
```

Review the JSON plan, then rerun without `--dry-run` to apply it. In a source checkout, use `node dedicated/provision-zones.mjs` with the same options. Neither command launches a game.

## Map selection and worker limits

`--levels` takes distinct supported engine IDs. Setup includes Cordon and Garbage automatically, retains maps already listed in the configuration, and checks that every selected map can be reached from Cordon and can return to Cordon through the configured routes. Include intermediate maps when a distant map has no verified round trip. The check uses the pinned stock portal catalogue. [Supported surface maps](catalogue.md)

Setup retains existing configured workers, including the Cordon worker created by `setup --game`. It provisions only missing workers in separate `workerRoot/<level>` folders. The default root is `workers` inside the private server folder. An unconfigured destination that already exists blocks setup so you can review it. Place the private server folder and workers outside the launcher Game folder. Large stock archives may be hard-linked on the same volume.

Setup writes `persistSimulation=true`. It preserves the configured `maxZoneWorkers` unless the selected maps need a higher minimum or you supply `--max-zone-workers N`. Two maps need at least two slots. A configuration with more maps needs at least three slots because Cordon remains resident during a crossing between two other maps. Allow extra slots for concurrent players in different maps. Set a cap your host can support.

## Optional geometry

Pass `--geometry-dir PATH` for an extracted directory with `<engine-level>/level.ai` and `<engine-level>/level.cform` under it or under its `levels` subfolder. Setup validates each supplied pair it uses. Maps without an override can keep configured geometry or use a pair under the stock portal directory's `levels` folder. A selected map can run without geometry when no pair is available. [Geometry checks](geometry.md)

For additional maps that need geometry from a different folder, setup builds a private portal data folder inside the server directory. It copies the two verified portal inputs and the additional maps' geometry there. The original extraction is left in place.

## Configuration and recovery

On success, the command prints the path to a `server.cfg.before-zones-<id>` copy of the previous configuration and updates `server.cfg`. Keep that backup if you need to restore the old configuration while the server is stopped. Existing credentials, world saves, and worker folders are preserved. Setup uses the configured TCP port and worker locks to check that the server and workers are stopped before applying the plan.

After setup succeeds, start the server normally. Map worker runtime validation and live client travel are separate checks. [Map verification](map-verification.md)
