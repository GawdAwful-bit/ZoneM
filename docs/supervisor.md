# Optional dedicated server supervisor

From the extracted Windows server folder, run the supervisor with the bundled Node runtime.

```powershell
.\node.exe .\supervisor.mjs
```

The supervisor runs the dedicated server in a separate Node process and keeps its console output visible. It uses the same server folder, configuration, and data as a normal start. Use one server process per configuration. The ordinary `start.bat` remains available for a single run.

## Restart policy

After successful startup, an unexpected nonzero exit can trigger up to three automatic retries. The default waits are 1, 2, and 4 seconds. The budget is shared across the life of the supervisor. A startup failure ends the retry loop immediately so an invalid configuration, missing dependency, or occupied port can be fixed. A clean exit, including a local-admin stop, also ends supervision.

Press Ctrl+C in the supervisor's console to stop. It cancels any pending retry and gives the server 45 seconds to shut down through its normal stop path. If that deadline expires, the supervisor terminates the dedicated Node process and returns a failure. A forced termination or hard crash can leave native workers or their lock files behind. Check that those workers have exited before clearing stale worker locks or starting again.

## Options

```powershell
.\node.exe .\supervisor.mjs --directory 'D:\ZoneM server' --max-restarts 2 --backoff-ms 2000 --stop-timeout-ms 60000
```

| Option | Default | Purpose |
| --- | --- | --- |
| `--directory PATH` | Folder containing `supervisor.mjs` | Folder containing the dedicated `server.mjs` and its configuration |
| `--max-restarts N` | `3` | Automatic retries after readiness, from 0 through 20 |
| `--backoff-ms MS` | `1000` | First retry delay, from 1 through 30,000 milliseconds. Subsequent delays double up to 30 seconds |
| `--stop-timeout-ms MS` | `45000` | Grace period for shutdown, from 1 through 300,000 milliseconds |

The supervisor reacts to process exits. It does not poll the game's health or restart a process that is still running. Use the existing operator reports to inspect a live server.

## Verify recovery with disposable clients

From a repository checkout, run:

```powershell
node harness/supervised.mjs
```

The harness creates a temporary dedicated server on loopback and authenticates two synthetic clients through the client bridge. It waits for both accepted positions to reach SQLite, then has only its disposable server child exit abruptly. The same bridges reconnect after the supervisor restarts the server. The check verifies the restored world and character identities, accepted positions, and rejection of impossible moves. The harness deletes its temporary directory after shutdown and does not launch Monolith.

Run `node --test test/supervised.test.mjs` to include the scenario in automated checks.

## Packaging

Include `dedicated/supervisor.mjs` beside `server.mjs` and `node.exe` in the Windows package. The supervisor uses the existing `run(directory)` function and the server's signal handling. It needs no new settings in `server.cfg`.
