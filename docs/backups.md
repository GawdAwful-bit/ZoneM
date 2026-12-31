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
