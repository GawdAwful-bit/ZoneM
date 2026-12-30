# Installer backend

On Windows, run `node launcher/installer.mjs --root <launcher-directory>`. The directory must contain `payload/client/gamedata/scripts/zonem.script` and `zonem_render.script`, and either `tools/7z.exe` with its supporting files or an installed 7-Zip. The root must already exist. The installer requires at least 35 GiB free for an automatic download, or 25 GiB when importing the stock archive.

The installer attempts the normal official ModDB download for Anomaly 1.5.3. If ModDB does not supply a mirror, download the official full archive from the [ModDB release page](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153), then retry with `--archive <path-to-7z>`. Its published length and MD5 are checked before extraction. Monolith 2026.12.26 is downloaded from its official GitHub release and checked using the pinned SHA-256. To import that archive as well, pass `--monolith <path-to-zip>`. Imported archives are checked identically and remain untouched.

The game and release overlay are extracted into a temporary directory below the launcher root. The two ZoneM scripts are then copied into the staged game. On success, the staged directory is renamed to `Game`. An existing `Game` is never intentionally overwritten. Failure removes only this run's staging directory. An interrupted process can leave a `.zonem-install-*` directory for the user to remove. Progress appears on stdout. Failures appear on stderr and return a nonzero exit code. The backend never starts the game.

The stock release publishes an MD5 and file length, which detect accidental corruption but provide weaker authenticity assurance than a modern signed checksum. Download official archives only from their publishers.
