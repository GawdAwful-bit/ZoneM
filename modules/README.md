# ZoneM modules

A module is a local Anomaly add-on. RayLink's own mod support handles gameplay, content compatibility and replication. ZoneM resolves dependencies and builds a separate filesystem layout. It runs no additional game server. Treat scripts as executable code. Install only reviewed files from people you trust. The public browser cannot supply or enable modules.

## First module

The launcher starts in **ZoneM Freeplay** without optional packages. Use **New set** to open the local package folder, reload packages, select modules and save a named set. The launcher resolves exact dependencies and checks the layout before saving. Additional sets always include the freeplay policy. **Stock RayLink** bypasses it only for connecting to ordinary upstream servers.

1. Put a folder named **Modules** next to ZoneM.exe, using the structure below. The launcher package already includes the optional example.
2. Use the same RayLink build, set and package files on the server and participating clients. Start ZoneM after adding sets. Choose **example** under **Server modules**.
3. On the server PC, click **Prepare server layout** and select the original RayLink filesystem file used by the server, such as `fsgame_server.ltx`. Use the displayed `-fsltx zm_….ltx` argument in the existing dedicated command, replacing its previous filesystem argument. Keep all other options as they were. ZoneM does not start or stop the server.
4. On each client, choose the same set before clicking **Join server**. The optional example only writes a line to the game log when Anomaly calls `on_game_start`.
5. To remove optional packages, select **ZoneM Freeplay** and prepare its matching server layout. This does not roll back any changes a mod makes to a world. Back up a world before introducing gameplay mods.

```text
Modules/
  sets/
    example.json
  packages/
    zonem_example/
      module.json
      gamedata/
        scripts/
          zonem_example.script
```

## Format

A set is a JSON object mapping package IDs to **exact** versions.

```json
{"zonem_example":"1.0.0"}
```

A package declares its own ID, version and dependencies in module.json. For a dependency, put the required package ID and version inside `requires` using the same format as a set.

```json
{"id":"zonem_example","version":"1.0.0","requires":{}}
```

Use lowercase IDs starting with a letter. Additional letters, digits, hyphens and underscores are allowed up to 40 characters. Only one version of each package can be installed at a time. Use a new version whenever you change the package.

Allowed additions are lowercase `scripts/*.script` and `configs/**/*.ltx` or `.xml` files under gamedata. Prefix names with your package ID to avoid conflicts. Prefer RayLink's existing mod conventions such as `configs/coop_compat_<id>.ltx` and stock script callbacks. There is no custom packet, account, persistence or gameplay layer. Dependency resolution controls inclusion, not the engine's callback execution order.

## Isolation

ZoneM checks for missing packages, mismatched versions, cycles, links and conflicting files. It copies the selected installation's gamedata, the two verified freeplay script edits and local additions into a separate `zm_<hash>` directory. Client appdata stays in place. Preparing a server layout separates default player appdata into `appdata_zonem_server` and preserves an existing custom server directory. No package can replace a loose file in the original gamedata. A new loose file can shadow a packed resource.

The same files reuse a verified layout. A changed package produces a new one. While the game and server are stopped, you can remove obsolete generated directories and matching LTX files after verifying that no launch command references them. Do not remove the original gamedata, fsgame files or appdata.
