# Dedicated server world backups

Run these commands in PowerShell from the extracted Windows server folder. Both scripts read the world database path from `server.cfg`, using the server folder for relative configuration paths.

## Save a snapshot

```powershell
.\backup.bat
.\backup.bat 'D:\ZoneM snapshots\before-playtest.sqlite'
```

The default command prints the path to a timestamped snapshot in the server's `backups` folder. An explicit destination must be a new file. Use a local volume that supports hard links, such as NTFS, and copy the finished snapshot to your backup storage.

The server can stay online during backup. SQLite captures a consistent snapshot of committed world data, including changes still in its write-ahead log. The finished snapshot is one SQLite file.

Keep world snapshots private. Save `server.cfg`, your account and invite files, and any TLS certificate, private key, or password file separately. You need those files to recover the same configuration and access on another machine.

## Restore a snapshot

1. Stop the dedicated server with Ctrl+C and wait for it to finish shutting down. Close any other tools using the world database. Keep the server stopped until the restore command exits.
2. Run the command below with your snapshot path. Use a single, finished snapshot file.
3. After the command reports success, start the server with `start.bat`.

```powershell
.\restore.bat '.\backups\world-backup-YYYY-MM-DDTHH-MM-SS-sssZ-ID.sqlite'
```

Restore checks the ZoneM schema and SQLite integrity. It reserves the configured TCP listener for the duration of the operation and checks exclusive access to an existing database. A busy or unavailable listener blocks restore. For an existing world, restore first saves a `world-before-restore-*.sqlite` snapshot in `backups` and prints its path. Use that file with the same restore command to roll back. If the configured world file is missing, restore creates it from the snapshot. Restore writes only world state and its backup files. Player credentials and server configuration stay in their original files.

If an interrupted restore leaves a `.restore-lock` file beside the world database, verify that the restore process has exited and the server is stopped before removing that lock file and retrying. Keep SQLite's `-wal`, `-shm` and `-journal` files beside the active database so SQLite can recover them.

## Back up SQLite and native worker saves together

Use this option when you need a coordinated recovery point for the dedicated database and your [persistent native workers](worker-saves.md).

1. Stop the dedicated server normally and wait for its workers to finish saving and exit. Keep the server and workers stopped until backup finishes.
2. Use the command below with a new folder under an existing private directory. On Windows the new folder inherits its parent's access controls.

```powershell
.\backup.bat --with-worker-saves 'D:\ZoneM private\playtest-bundle'
```

The bundle contains a standalone `world.sqlite` and the committed generation for every configured worker. Each configured worker needs a successful persistent shutdown before it can be bundled. The tool reads `simulationGame` for Cordon and `garbageGame` for Garbage from `server.cfg`. It reserves the configured server port, checks exclusive access to SQLite, and holds the worker startup locks while reading their saves. Consider a bundle complete when the command reports success and the folder contains `bundle.json`.

The bundle captures the worker manifest, the corresponding `.scop` save, and its matching `.scoc` script state when the manifest includes one. It contains no game installation, credentials, or server configuration. SQLite-only backups remain available through the commands above.

If a backup is interrupted, check that both the backup process and the workers have exited before removing any leftover `.zonem-host.lock` file. Use a new destination when retrying.

### Restore a bundle into a private folder

With the server stopped, restore the bundle to a new folder under an existing private directory.

```powershell
.\restore.bat --with-worker-saves 'D:\ZoneM private\playtest-bundle' 'D:\ZoneM private\recovered'
```

The command verifies the SQLite schema and integrity, checks the database and worker file checksums against their manifests, and extracts the verified files. It leaves the configured database and worker installations in place.

To use the recovered world, point the intended server's `database` setting at the restored `world.sqlite` or use the SQLite-only restore command on that file. For each restored level, copy the contents of its `workers/<level>/appdata/zonem_saves` folder into the matching save folder under a freshly provisioned worker Game directory. Configure those worker directories, enable `persistSimulation=true`, and use the same game build and content as the backup. Keep the original bundle until you verify the recovered world.
