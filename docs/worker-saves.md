# Persistent native worker worlds

Native worker saves are opt-in. Set `persistSimulation=true` in server.cfg. The dedicated server passes `persist: true` to `startWorker(root, { level, persist })`. The default starts a fresh native world each time. Use the same provisioned worker directory and assigned level across restarts.

## Stop and restart

1. Use the dedicated server's normal shutdown and wait for it to finish. The worker asks Monolith to save, validates the result, and exits before the server publishes a new save manifest. A persistent stop waits up to 30 seconds for the engine before trying to terminate it.
2. Restart with persistence enabled. The worker loads the save referenced by `appdata/zonem_saves/zonem-<level>.json`. A worker with no manifest starts a new world.

The manifest points to a uniquely named native `.scop` save and records its size and checksum. It also records the matching `.scoc` script state when the engine writes it. Shutdown failures leave the previous manifest in place. Startup reports a missing or changed file instead of silently replacing a world referenced by an invalid manifest.

## Back up or recover a worker

Stop the worker before copying or restoring save files. Keep the manifest and its matching `.scop` and `.scoc` files together. The simplest backup is a copy of the worker's entire `appdata/zonem_saves` directory. Retain the same game build, content and worker level when restoring.

Copy a known-good backup into the intended worker directory while the server is stopped, then restart with persistence enabled. Keep earlier backups if you need to roll back. Older native generations and failed save attempts can remain on disk. Remove unreferenced generations only after confirming the current save and any backups you want to retain.

Worker saves and the dedicated server's SQLite snapshots cover different state. Save both with the server stopped when you need a coordinated recovery point. [SQLite backup instructions](backups.md)

Run `node harness/native-save.mjs PATH_TO_GAME NEW_DISPOSABLE_FOLDER` to verify a real death and a cold restart. The harness provisions a separate game folder and leaves its save available for inspection.
