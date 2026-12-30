# ZoneM launcher for Windows x64

This is a development build. The [playtest checklist](../ROADMAP.md) is still open. There is no public client release yet.

## Installation

1. Extract the whole launcher ZIP into a writable folder and run `ZoneM.exe`. Keep its supporting folders beside it.
2. **Install** tries the official Anomaly 1.5.3 download from ModDB. Allow 35 GiB of free space. Some requests receive HTTP 403. If that happens, use **Open official ModDB download** and drag the full `.7z` onto the launcher or use **Choose archive**. Leave it compressed. An imported archive requires 25 GiB of additional space.
3. The [installer](installer.md) checks the archive, downloads and verifies [Monolith MT 2026.12.26](https://github.com/themrdemonized/xray-monolith/releases/tag/2026.12.26), and installs both ZoneM scripts. The game lives in `Game/` beside the launcher. An existing game folder is never replaced. If a folder is incomplete, back it up and move it aside before retrying.

## Joining a saved server

Drop a private player invite JSON onto the launcher or use **Add server**. The [dedicated server](dedicated.md) creates a starter invite for local use. **Refresh** shows the server name, address, player profile, population and elapsed query time. Queries do not send credentials. The browser currently lists saved invites only.

**Join server** starts the local bridge and Anomaly DX11. Load a save or start a new game from the menu. The bridge connects once it sees a live actor. Characters must share a level and be nearby to see each other. The worlds still run independently.

Invites are stored in `Servers/` and contain access tokens. Keep them private. A remote server needs a publicly or locally trusted TLS certificate. Remove an invite by deleting its JSON file while the launcher is closed.

## Updates

After installation **Update** stays disabled unless the [latest stable GitHub release](https://github.com/GawdAwful-bit/ZoneM/releases) has a newer three-part version and a compatible `ZoneM-payload.json` asset with a SHA-256 digest. **Refresh** repeats the check. Commits on main do not trigger updates.

The updater verifies the asset length, digest, schema and version. It backs up the six bridge and script files and the installed scripts before replacing them, and restores prior files on a write failure. It leaves saves and game settings alone. Recovery after power loss and live release upgrades still need verification. The launcher runtime and engine currently require separate upgrades.

## Build and inspect

Build with Windows x64, .NET 8 SDK, PowerShell 7, Node.js 24 with its matching distribution LICENSE, and 7-Zip in the standard Program Files location.

```powershell
./launcher/build.ps1 -NodeLicense C:/build/node/LICENSE
```

The build creates `artifacts/ZoneM-launcher-win-x64.zip` and a versioned payload in `artifacts/ZoneM-payload.json`. The ZIP excludes the game, invites and backups. Use a clean build directory for distribution. The bundled [7-Zip](https://www.7-zip.org/) components are covered by the included license. [7-Zip source code](https://www.7-zip.org/download.html) is available from the project.

For unattended inspection, `ZoneM.exe --preview C:/temp/launcher.png` renders the current browser after refresh and exits. See [paired game tests](pair-setup.md) for real-client checks.
