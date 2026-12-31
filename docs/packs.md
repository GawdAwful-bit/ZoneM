# Server-specific asset packs

Set `packManifest` in server.cfg to the local manifest filename. Leave it empty for the standard game. Only authenticated preflight and welcome frames include this manifest.

A pack adds data files for a single game session. The launcher pack module accepts legacy DXT1, DXT3 and DXT5 DDS textures and framed Ogg Vorbis sounds. The game still decodes the assets. Scripts, binaries, configurations, archives and other file types are outside the pack format.

## Manifest

The server supplies a JSON object in the `packs` field of its authenticated `ready` and `welcome` replies. The manifest has exactly three fields.

- `schema` is `1`.
- `roots` selects the packs for this server as `{ "id": "...", "version": "..." }` objects.
- `packs` contains the catalog. Each entry has `id`, `version`, `requires` and `assets`. Dependencies in `requires` are exact ID and version pairs. Each asset has `path`, `bytes` and a lowercase hexadecimal `sha256` digest.

```json
{
  "schema": 1,
  "roots": [{ "id": "cordon", "version": "1.0.0" }],
  "packs": [
    {
      "id": "cordon",
      "version": "1.0.0",
      "requires": [{ "id": "common", "version": "1.0.0" }],
      "assets": []
    },
    {
      "id": "common",
      "version": "1.0.0",
      "requires": [],
      "assets": []
    }
  ]
}
```

Use three numeric version components. Pack IDs and asset name segments contain lowercase ASCII letters, digits, underscores or hyphens, start with a letter or digit, and have at most 32 characters. Windows device names are reserved. Asset paths start with `textures/` and end in `.dds`, or start with `sounds/` and end in `.ogg`. Paths may contain up to three subdirectories. A declared asset path such as `textures/signs/marker.dds` in `cordon` resolves to `Game/gamedata/textures/zonem_packs/cordon/signs/marker.dds`.

The resolver selects the transitive closure of the roots in dependency-first order. Missing dependencies, cycles and incompatible versions of the same selected ID fail validation. The limits are 8 KiB of compact UTF-8 manifest JSON, 32 catalog entries, 256 selected assets, 16 MiB per asset and 64 MiB total. DDS textures must be two-dimensional and at most 4096 pixels per side.

## Player setup

Place the assets you want to use under `Packs/<id>/<version>/` beside `ZoneM.exe`. Preserve the relative asset paths exactly. For the texture example above, place the file at `Packs/cordon/1.0.0/textures/signs/marker.dds`. The launcher verifies these local files and temporarily installs them for the session. It does not request assets from the server.

If a required local file is missing or fails verification, the launcher shows an error before starting Anomaly. Obtain matching files from a source you trust and try again. The source files in `Packs/` remain available for future joins.

## Server integration

Run `resolvePackManifest(manifestJson)` when preparing the catalog. Run `verifyPackAsset(assetDescriptor, bytes)` against the files players will install locally. The descriptor is the asset object from the manifest. The verifier checks byte count, SHA-256 and format framing and returns a verified copy.

For a server using packs, include the same manifest object on both the authenticated `check` response (`type: "ready"`) and every successful `join` response (`type: "welcome"`). The launcher compares the manifest as a whole, including array order, and ignores object key order. Leave `packs` out of the public `status` response. For a server with no packs, omit `packs` from both replies.

The launcher checks `ready.packs` before starting the game. If `welcome.packs` first appears after launch or differs from the checked manifest, the launcher ends the session and cleans up its installed packs. Keep the manifest stable between check, join and reconnect. No additional endpoint is needed.

## Launcher integration

The controller includes `launcher/packs.mjs` in the packaged payload. The authenticated check returns a canonical manifest string when the server declares packs. The controller uses `installLocalPacks` to install from the player's `Packs/` directory and `checkWelcomePacks` to verify each welcome.

```js
const checkedManifest = sessionPackManifest(ready);
const installation = await installLocalPacks(launcherDirectory, checkedManifest);
try {
  await startAndWaitForGame({
    onWelcome: (welcome) => checkWelcomePacks(checkedManifest, welcome),
  });
} finally {
  await installation?.cleanup();
}
```

`launcherDirectory` contains the existing `Game/` directory and the optional `Packs/` directory. `installation.assets` contains the manifest fields, pack ID and version, and the resource path relative to `Game/gamedata`. Mounts are additive and namespaced by pack ID. Use those names in the stock game integration. The pack itself cannot activate game logic.

Every selected asset is verified before the first game-directory write. Install uses exclusive directories and files, preserving existing pack destinations and stock files. The launcher must serialize pack installation and cleanup for each game directory and keep the game closed during both.

If an install fails, rollback removes earlier assets and any partial file whose bytes still match the corresponding prefix of the verified asset. Cleanup checks the original parent directories, file identity and contents before deleting a file, then removes empty directories it created. A replaced directory, an edited file or an added hard link can block removal. The launcher reports the blocked path under `Game/` and continues cleaning up other assets. Keep the game directory writable only by trusted local processes during the session.

If the launcher is terminated before cleanup, an abandoned pack directory can block a later install. Inspect the relevant `zonem_packs/<id>` directory after the game closes and move it aside before retrying. No automatic crash cleanup is performed.
