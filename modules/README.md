# ZoneM server mods

## Included opt-in sets

| Choose | What players get |
| --- | --- |
| **character** | [First-join form](packages/zm_character/README.md) with the host's faction and a gear review |
| **pda_chat** | [Global in PDA Messages](packages/zm_pda_chat/README.md) with the native chat composer |
| **housing** | [15 homes with fitted repairs](packages/zm_housing/README.md) with a server-side deed and protected locker |
| **business** | [Buy 100 Rads or choose from 11 stall locations](packages/zm_business/README.md), supply goods and collect sales |
| **community** | All four features |

See the [location and price guide](SITES.md) for door and counter coordinates. Housing and businesses include [shared server settings](packages/zm_estate/README.md) for property taxes and NPC commission. All charges default to zero.

For an unmodified copy of this release's **community** set on b102, select the set, click **Prepare server layout…** and use the resulting filesystem argument on the dedicated server. Use a disposable world while testing. Give players the address and the link below. The public listing can carry the same link. The main branch URL tracks the latest set, so pin the matching Git commit in place of `main` when keeping an older server build. Modified sets need their own export.

```text
https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/main/modules/hosted/community/manifest.json
```

## Join a modded server

Select a **Public** or **Saved** listing marked **Server mods**. For an unlisted server, enter its address and paste the operator's HTTPS manifest URL into **Server mod link**. Use **Save address** to keep both. Selecting a linked server fetches the manifest and contacts its file host, which can see your IP address.

Check the source URL, package versions, script count and size. Only click **Trust and install** for a publisher you trust. ZoneM remembers approval for that exact server, URL and manifest. A new manifest requires approval, even if the version labels are unchanged. Mods can run code inside the game. Hashes check integrity against the manifest. They cannot establish who authored it or whether its contents are safe.

ZoneM downloads missing files, checks the finished layout and leaves **Join server** to you. Join checks again for updates. Cancel, a bad download or a different base blocks that launch. Retry on the same listing. If a generated layout was modified, close the game and move only that layout aside before retrying. Switching to a listing without a link restores the local module picker.

## Publish a set

1. Start with the same b102 build as your players. Choose **New set…** to pick local packages, or select the bundled **example**. Leave the server mod link blank. See [Freeplay setup](../server/README.md) for the dedicated server.
2. Select **Export server mods…** and choose an empty destination outside the game and Modules directories. Use the displayed `-fsltx` flag on the matching dedicated installation. For an existing custom server filesystem, use **Prepare server layout…** with the original LTX and the same set on that server. Back up the world before changing stateful modules.
3. Upload **only the contents of the export folder** to a static HTTPS directory. Upload the hash-named `.bin` files first, then `manifest.json`. Serve the exact bytes with HTTP 200, without redirects, login, compression or query strings. Use a public DNS name that resolves to public IPv4 on port 443. Keep the URL under 321 characters. Use a stable URL and configure the host to revalidate the manifest.
4. Share the address and URL directly for private play. For a public listing, run the companion next to the running dedicated instance.

```powershell
./Advertise.ps1 -Name "My server" -Mods "https://mods.example.com/freeplay/manifest.json"
```

The public directory advertises the URL. The operator supplies file hosting. Everything uploaded is public, including scripts and configuration. Keep secrets and private server settings outside packages. Only distribute content you have permission to share.

For updates, bump the changed package and its references, re-export, prepare the corresponding server layout and switch the manifest with the server update. Keep old files available for rollback. To revert, restore both the old manifest and matching server layout. World changes may need a backup.

## Package authoring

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

### Supported gamedata additions

| Folder | Formats | Examples |
| --- | --- | --- |
| scripts | .script at the root | Lua callbacks, AI logic and UI |
| configs | .ltx, .xml | Entity definitions, behavior, UI and localization |
| sounds | .ogg, .thm | Dialogue and effects |
| textures | .dds, .thm, .seq | Skins and icons |
| meshes | .ogf, .omf, .dm | Models and motion libraries |
| anims | .anm, .anms | Animation data |
| particles | .pe, .pg | Particle assets |
| shaders | .ps, .vs, .gs, .hs, .ds, .h, .s | Renderer-specific shader sources |

Use ordinary relative paths, lowercase folder roots and lowercase script names. Prefix files with the package ID. Use engine-ready data and existing callbacks. For a custom NPC package, include a compatible creature definition, model, motion library, textures, sounds and an initialization script. Register the definition and route spawn decisions through the world authority. Avoid independently spawning on each client. File delivery alone cannot register a new class or replicate new behavior. Native DLLs, executables, arbitrary archives and replacement engine builds are excluded.

Follow the [Anomaly gamedata layout](https://robe127.github.io/stalker-anomaly-modding-guide/getting-started/gamedata-structure/) and [Actor Editor guide](https://anomaly-modding-book.netlify.app/docs/modding-tools/sdk/actor-editor) for asset preparation. Use the pinned [RayLink mod API](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/docs/COOP_API.md) for host requests, callbacks and persistence, including `configs/coop_compat_<id>.ltx` routing when needed. The [FiveM resource manifest](https://docs.fivem.net/docs/scripting-reference/resource-manifest/) informed explicit package dependencies. ZoneM resolves exact versions for inclusion. The engine controls execution order.

## Transfer and limits

[Example manifest](https://github.com/GawdAwful-bit/ZoneM/blob/main/modules/demo/manifest.json) · [Launcher tests](https://github.com/GawdAwful-bit/ZoneM/blob/main/launcher/checks/PackChecks.cs) · [Module designs](DESIGNS.md)

Format 1 lists resolved package versions, relative paths, byte counts, SHA-256 digests and a matching layout fingerprint. A file comes from `<hash>.bin` beside the manifest. The launcher checks cached files and fetches up to four missing files at a time. Only the add-ons are exported. The layout fingerprint also covers the local loose gamedata and verified Freeplay edits.

Limit each manifest to 4 MiB, 256 packages and 16,000 files. Each file can be up to 1 GiB and the expanded set up to 8 GiB. Allow room for both the cache and the prepared layout. The design avoids archive extraction and restricts paths and network destinations following [Microsoft archive guidance](https://learn.microsoft.com/dotnet/standard/io/zip-tar-best-practices) and [OWASP network request guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

`ServerMods/files` next to ZoneM.exe holds the reusable download cache. Removing `ServerMods/approved` while the launcher is closed resets trust decisions. Removing the whole cache also forces fresh downloads.

## Isolation

ZoneM checks for missing packages, mismatched versions, cycles, links and conflicting files. It copies the selected installation's gamedata, the two verified freeplay script edits and local additions into a separate `zm_<hash>` directory. Client appdata stays in place. Preparing a server layout separates default player appdata into `appdata_zonem_server` and preserves an existing custom server directory. No package can replace a loose file in the original gamedata. A new loose file can shadow a packed resource.

The same files reuse a verified layout. A changed package produces a new one. While the game and server are stopped, you can remove obsolete generated directories and matching LTX files after verifying that no launch command references them. Do not remove the original gamedata, fsgame files or appdata.
