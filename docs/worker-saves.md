# Persistent native worker worlds

The dedicated server enables world persistence by default. Each ready map gets a new snapshot every 120 seconds and a final one on clean shutdown. Set snapshotSeconds between 30 and 3600 in server.cfg. The timer starts after the map is ready and restarts when each attempt finishes. Failed attempts count as save errors. Reserve persistSimulation=false for disposable workers. Use the same provisioned worker directory and assigned level across restarts.

## Take a live snapshot

Once the worker is ready, server-side code can call `await worker.snapshot()`. It returns `{ stem }` after publishing a unique save generation. Calls that overlap on one worker share the same result. Schedule snapshots on running persistent workers and handle rejections. The worker API leaves the schedule to its caller.

The worker reads a private `snapshot.txt` request in `appdata/zonem`. It drains temporary combat proxies and their equipment, then queues a native save while population reporting remains active. It briefly pauses proxy combat and command handling during the save. Once Monolith validates the native save and confirms matching script state, the worker writes `worker-snapshot-saved.txt` and resumes combat. The server fingerprints and flushes the `.scop` and `.scoc` files asynchronously, then atomically replaces the same manifest used for shutdown saves. The process stays running.

The live receipt deadline is 30 seconds. A timed-out request has no authority to publish, and any late files stay tracked until process exit or startup recovery. A timed-out worker can still attempt its final shutdown save. Further live snapshots require a worker restart. If proxy cleanup cannot safely finish, proxy combat stays paused while cleanup retries.

Call `stop()` normally on shutdown. It waits for an in-flight snapshot to settle, then requests a fresh final save. Live snapshots require a script sidecar. The final save still supports an engine that confirms a native-only save.

## Stop and restart

1. Use the dedicated server's normal shutdown and wait for it to finish. A persistent stop gives Monolith 30 seconds to save and exit. If the worker has already written a complete receipt for the requested final generation at that deadline, it gets one additional 15-second window to exit before termination. The server publishes a new save manifest only after a clean exit and validation of the receipt and its save files.
2. Restart with persistence enabled. The worker loads the save referenced by `appdata/zonem_saves/zonem-<level>.json`. A worker with no manifest starts a new world.

The manifest points to a uniquely named native `.scop` save and records its size and checksum. It also records the matching `.scoc` script state when the engine writes it. The existing manifest remains selected until publication. A cleanup failure after publication retains the new and preceding committed records. Startup reports missing or changed files referenced by the manifest.

Each level keeps the current generation and one preceding committed generation. Starting with the second successful save, the manifest's `previous` record identifies the preceding generation. The worker's cleanup journal lets it remove failed or retired generations after interrupted live saves and shutdowns. Cleanup covers the specific save, script state and thumbnail named in the journal. Stock autosaves, other levels and old files with no ownership record remain available.

If the cleanup journal cannot be reconciled or its files cannot be removed, persistent startup reports the problem. Keep the journal and manifest together while investigating. If an interrupted process leaves the worker lock in place, verify that both the server and Monolith have exited before removing `.zonem-host.lock` and retrying.

## Back up or recover a worker

Stop the worker before copying or restoring save files. Keep the manifest and its matching `.scop` and `.scoc` files together. The simplest backup is a copy of the worker's entire `appdata/zonem_saves` directory. Retain the same game build, content and worker level when restoring.

Copy a known-good backup into the intended worker directory while the server is stopped, then restart with persistence enabled. To roll back to the retained preceding generation, first back up the save directory. With no pending cleanup journal, swap the manifest's top-level save record with its `previous` record. Keep only one nested `previous` record so the former current generation remains available. The worker checks the selected generation's files when it starts. Keep separate backups if you need more than one rollback point.

Worker saves and the dedicated server's SQLite snapshots cover different state. Each live snapshot represents one native map. Save both native and SQLite state with the server stopped when you need a coordinated recovery point. [SQLite backup instructions](backups.md)

Run `node harness/native-save.mjs PATH_TO_GAME NEW_DISPOSABLE_FOLDER` to verify a real death and a cold restart. The harness provisions a separate game folder and leaves its save available for inspection.

The accelerated [scheduler regression](../test/live-snapshots.test.mjs) arms each shortened timer once the observer has recorded its baseline. It still verifies the actual worker request lies between two advancing population frames on a single TCP session. Production scheduling is unchanged. CoP handles `M_SAVE_GAME` in `xrServer.cpp`, xrRazom checks host policy in `xrr_net_rpc.cpp`, and Monolith serializes native state in `CALifeStorageManager::save`. The background timer belongs to ZoneM.

Use the --live option with the native-save harness to interrupt just the disposable Monolith child after two successful in-place generations. In the Windows test a real stalker died with an active targeting proxy present, the proxy returned after the first snapshot, and the second generation loaded the same dead stalker after interruption without retaining the transient proxy. Only the worker was interrupted in this test.
