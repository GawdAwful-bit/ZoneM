# Windows launcher readiness

## First launch

Extract the whole launcher ZIP into a writable folder and run `ZoneM.exe`. Use a separate folder from the Anomaly installation you plan to import. Allow at least 25 GiB free in the launcher folder for game setup.

With no `Game` folder, drop the full official Anomaly 1.5.3 `.7z`, or drop `AnomalyLauncher.exe` from an existing compatible installation. You can also drop `AnomalyDX11.exe` from its `bin` folder. Keep the archive compressed. The ModDB link opens in your browser. The installer verifies the stock source, downloads and verifies Monolith MT separately, then stages the completed game. [Installer details](installer.md)

If a `Game` path exists but is incomplete or inaccessible, the launcher asks you to back it up and move it aside. The installer preserves existing `Game` paths. A missing installer bundle calls for a fresh extraction of the complete ZIP. After setup, the launcher checks the installation markers again before enabling **Join server** and checking for updates. The controller verifies the installed content in full before joining. Older packages can still reach **Update** when their game and the original two ZoneM scripts are present and the newer loot script is missing.

## Updates and player profiles

For a detected game, **Update** appears at startup and after setup. Select **Refresh** to check again if the installation changes or the update service is unavailable. **Update** is enabled when the controller reports a newer version. A missing version or update bundle requires the complete ZIP. After a confirmed update, the launcher closes so the helper can replace its files and reopen it. If it does not reopen, check `ZoneM-update.log` beside the executable.

The **Player** field is supplied by the controller. **Save** confirms a name change after the controller returns the saved identity. List refreshes preserve an unsaved edit. The identity key and saved name stay in `%LOCALAPPDATA%/ZoneM` by default, or in `ZONEM_PROFILE_DIR` when set. Keep that folder through upgrades and use the encrypted backup workflow for a portable copy. [Profile backup and restore](profile.md)

## Release prerequisites

- Use Windows x64, the .NET 8 SDK with the Windows Desktop targeting and Windows x64 runtime packs, PowerShell 7, Windows x64 Node.js 24, the full license matching that Node.js distribution, and 7-Zip in the standard Program Files location. The launcher build embeds the .NET runtime and bundles Node and 7-Zip.
- Set the intended release version in both `package.json` and `launcher/ui/ZoneM.csproj`. The package writer stamps `payload/version.txt` from `package.json` and the updater requires a strictly newer three-part version. If shipping an explicit server directory, supply its approved descriptor during packaging.
- Distribute the complete Windows x64 launcher ZIP. For in-app updates, provide the ZIP and the matching signed `ZoneM-manifest.json` on the configured GitHub release. The manifest must match the release tag, ZIP size and SHA-256, and verify with the public key pinned in the launcher updater. [Release process](releases.md)
- Player setup needs a verified official archive or compatible stock source, a writable extraction with at least 25 GiB free, and access to the official Monolith MT download. The update check also needs access to GitHub.

Run `dotnet build launcher/ui/ZoneM.csproj --nologo` and `node --test test/launcher-ui.test.mjs test/installer.test.mjs test/launcher.test.mjs test/profiles.test.mjs` before packaging. The readiness fixture uses temporary files and requires a Windows .NET 8 SDK. A release smoke still needs a fresh ZIP extraction on a clean Windows PC, a full archive or existing-game import, a saved-name check across restart, and a signed update from an older installed copy.
