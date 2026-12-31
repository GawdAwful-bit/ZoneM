# ZoneM 0.5 launcher for Windows x64

See the [Cordon playtest](playtest.md) for setup and the two-player checklist.

## Installation

1. Extract the whole `ZoneM-launcher-win-x64.zip` into a writable folder and run `ZoneM.exe`. Keep the bundled files beside it.
2. Choose one installation source and drag it onto the launcher.

   - **Official archive.** Drop the full, compressed Anomaly 1.5.3 `.7z`. The download link in the launcher opens the official ModDB page. [Official Anomaly 1.5.3 archive](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153)
   - **Existing installation.** Drop `AnomalyLauncher.exe` or `bin/AnomalyDX11.exe` from an Anomaly 1.5.3 installation. Use a ZoneM folder outside the source installation. The selected executable identifies the source folder. The installer copies verified stock files and creates fresh game data.

Allow at least 25 GiB free in the launcher folder. The installer verifies the source, downloads and verifies Monolith MT, and adds the ZoneM scripts. The result lives in `Game/` beside the launcher. If that folder already exists and is incomplete, back it up and move it aside before trying again. [Installer details](installer.md)

## Server browser

- **Internet** opens by default and shows servers advertising to the hosted ZoneM directory. Drop a directory JSON file onto the launcher or select **Import invite or directory** to browse a different directory. [Server directory setup](master.md)
- **Favorites** lists saved servers. Select a server to add or remove it from favorites. **History** lists servers you have joined.
- **Private** lists saved player invites. Drop your own invite JSON onto the launcher or use **Import invite or directory**. The launcher opens **Private** after importing it. Use **Remove invite** to forget a saved profile. Invites in `Servers/` contain access tokens and the server certificate. Keep them private. [Private server setup](dedicated.md)
- **Direct Connect** takes a `host:port` address. On first contact, compare the certificate fingerprint shown by the launcher with the fingerprint supplied by the host before accepting it.

Use search or **Joinable only** to narrow the list. Select a server to see its description, region, tags, mods and any reason it is unavailable. The list shows population, map and ping. If the launcher can read an Internet listing but cannot reach the game server, it shows the advertised details and disables joining. Use **Refresh** to query again.

Edit **Player** and select **Save** to set the display name used on Internet and Direct Connect servers. Use 2–24 ASCII letters, digits, underscores or hyphens. Renaming keeps the same player ID. The launcher stores the identity and its private key in `%LOCALAPPDATA%/ZoneM` by default. Keep the key private. Use **Back up profile** and **Restore profile** for [encrypted backups](profile.md). Private sessions use the profile supplied in the invite.

## Joining a session

Select **Join server**. Enter the server password in the masked prompt if asked. ZoneM checks the executable, overlay, libraries and stock archives. Allow several minutes for the first full scan on a slower disk. The launcher reuses stored hashes for large archives while their file identity, size and timestamps match. Missing files or incompatible content stop startup.

Every join opens a fresh Anomaly DX11 game in Rookie Village. A persistent server restores multiplayer progress from its own saves. The bridge places your character at the server-assigned position and transfers you first if that position is on another supported map.

The launcher uses `Game/appdata/zonem-user.ltx` and isolates any stock saves Anomaly creates under `Game/appdata/zonem_saves`. It temporarily stages quick-start settings in `gamedata/configs/axr_options.ltx` and restores the original on exit. If interrupted with an existing settings file, restore the adjacent `.zonem-backup` before retrying.

## Updates

After installation, the launcher checks for a newer build at startup and when you select **Refresh**. **Update** is enabled when a newer GitHub release or prerelease offers the full launcher ZIP and a valid signed manifest. [ZoneM releases](https://github.com/GawdAwful-bit/ZoneM/releases)

Select **Update** and confirm the download and restart. The updater verifies the signature on `ZoneM-manifest.json` and checks the full ZIP against the size and SHA-256 digest in that manifest before staging the update. When staging succeeds, ZoneM closes so the updater can replace `ZoneM.exe` and the bundled launcher files, then reopen ZoneM.

Most 0.2 builds need a manual upgrade. Download the new full ZIP from the release and extract it into a new writable folder.

## Build and inspect

Build with Windows x64, .NET 8 SDK, PowerShell 7, Node.js 24 with its matching distribution LICENSE, and 7-Zip in the standard Program Files location.

```powershell
./launcher/build.ps1 -NodeLicense C:/build/node/LICENSE -DirectoryDescriptor master/official.json
```

The build creates `artifacts/ZoneM-launcher-win-x64.zip` with the versioned payload inside. The ZIP excludes the game, invites and backups. Use a clean build directory for distribution. The 7-Zip components come with their license. [7-Zip source code](https://www.7-zip.org/download.html)

For unattended inspection, `ZoneM.exe --preview C:/temp/launcher.png` renders the current browser after refresh and exits. See [paired game tests](pair-setup.md) for real-client checks.
