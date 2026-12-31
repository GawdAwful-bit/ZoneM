# Installer backend

On Windows, select one Anomaly 1.5.3 source.

- Download the official full archive and run `node launcher/installer.mjs --root "<launcher-directory>" --archive "<Anomaly 1.5.3.7z>"`. The installer checks the published length and MD5 before extracting it. [Official ModDB release](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153)
- Select an existing installation and run `node launcher/installer.mjs --root "<launcher-directory>" --existing "<AnomalyLauncher.exe>"`. You can also select `bin\AnomalyDX11.exe` inside that installation. Use a launcher directory outside the source game.

The launcher directory must already exist and have at least 25 GiB free. It needs `payload/client/gamedata/scripts/zonem.script` and `zonem_render.script`, plus either `tools/7z.exe` with its supporting files or an installed 7-Zip.

The existing-game import checks the full set of stock DB archives, stock filesystem and audio configuration, and required runtime libraries against pinned sizes and SHA-256 digests from the official release. An existing Monolith overlay is compatible when those stock files match. The executable selection locates the game directory. The installer copies only the verified stock files into fresh staging and rejects symbolic links and junctions along their paths. The new installation starts with fresh appdata and the ZoneM scripts in gamedata. Source saves, mods, loose scripts, and executables stay in the source game.

The installer downloads Monolith MT 2026.12.26 from its official GitHub release and checks the pinned SHA-256 before extraction. Pass `--monolith "<release-zip>"` to supply the same archive locally. The installer uses the executable and overlay from the verified release in both installation modes.

The installer prepares the game in a temporary directory below the launcher root and renames it to `Game` after installation succeeds. An existing `Game` is preserved. Failure removes this run's staging directory. An interrupted process can leave a `.zonem-install-*` directory for the user to remove. Progress appears on stdout. Failures appear on stderr and return a nonzero exit code.

The stock release publishes an MD5 and file length, which detect accidental corruption but provide weaker authenticity assurance than a modern signed checksum. Download official archives only from their publishers.
