# Supervised recovery with two live games

Run from the repository root on Windows with Node.js 24. Use matching, fully installed ZoneM launchers, a matching extracted dedicated package and a new output directory. Allow space for two game copies and, with the optional worker, a third. Staging copies the inputs so the launchers, saves, profiles and server world you started with are preserved.

```powershell
node harness/game-supervised.mjs --alpha .local/public-alpha --bravo .local/public-bravo --server .local/server-PACKAGE --root .local/recovery13
```

Add `--worker .local/WORKER` to copy and launch an existing Cordon worker fixture created with the dedicated worker setup. Point to the game directory containing `.zonem-host`. The launcher and worker inputs must be separate and idle. The worker starts a fresh Anomaly simulation and keeps its original process through the server outage.

Add `--link-archives` to speed up staging on a volume that supports hard links. The option shares large numbered stock archives such as `Game/db/levels/level_l01_escape.db0` with the source. It applies to both launchers and the optional worker. Each staged game still gets independent configuration, scripts, binaries, saves and runtime files. Archive linking falls back to copying across volumes or when the filesystem declines the link. The report records how many archives were linked.

Use trusted idle game inputs and leave the shared archives untouched for the duration of the run. A hard link exposes the same file contents through both paths, so use the default full copy when an archive may be edited. Normal cleanup unlinks staged archives before removing the rest of the session directory.

The harness provisions two private TLS accounts and a fresh SQLite world on loopback. Both clients start through the packaged launcher backend. The harness uses the existing native test step to move each actor and waits for the accepted coordinates and yaw to reach SQLite. It then sends an abrupt termination to the dedicated child PID published over the supervisor's private output pipe. The supervisor gets one automatic restart on the same port. The launcher connections retry on their own.

The run requires both original game processes to remove their offline peer, advance their actor sequences and authenticate again. Each running game must apply the restored position and render exactly one remote player. The replacement welcomes must contain the same character IDs, world ID and committed poses. SQLite must retain exactly two character rows and the original world metadata, including its clock epoch. With a worker, both clients must receive shared native entity IDs before and after replacement, and the same worker must publish a newer population frame.

Read `report.json` for process IDs, outage readbacks, checkpoint evidence and the pass or failure state. `supervisor.log` records the observed hard exit and restart. The harness uses the packaged supervisor when present and records which script ran. The games quit at the end and the harness removes its staged copies and temporary credentials after cleanup. If cleanup fails, keep the remaining `session` directory private.

The scenario exercises private launcher accounts, one map and one abrupt dedicated restart. It does not cover Windows delegated OS accounts, WPF interaction, or recovery after loss of the native worker itself. Use the focused tests to exercise the supervisor's external hard-kill path and validation without launching games.

```powershell
node --test test/game-supervised.test.mjs test/supervised.test.mjs test/playtest.test.mjs
```

## Windows live result

With two fresh DX11 clients and a separate Cordon worker, the harness terminated the dedicated process after both characters moved. Both clients removed their offline peer, reauthenticated to the replacement without restarting, and showed exactly one peer each. The server restored both character IDs, the same world, clock epoch and checkpoint coordinates. The worker advanced from frame 394 to 428 and both games received shared entities again. The full run took 143 seconds including staging. This test keeps the worker outside the crashed process. Worker loss and Windows account isolation require separate checks.

The first run found a 74 cm drift when the engine tried to find a free spot for an already placed actor. The bridge now avoids repositioning a stationary actor within one centimetre of its accepted checkpoint. The live rerun passed with the original eight-centimetre test tolerance.
