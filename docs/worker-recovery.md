# Recover native worker saves after a server crash

When a dedicated server owns its native worker directly, a hard exit can leave the native process running and its `.zonem-host.lock` on disk. The supervisor retries the server, but the replacement refuses to start a second worker in that folder. A lock file by itself cannot establish whether the native process has exited. Leave the old lock and worker folder in place while recovering.

## Recover into a fresh worker

1. Stop the supervisor. Identify the old worker through your normal operator controls. Before pointing the server at a replacement, verify that the old native worker has exited.
2. Provision a separate worker from the same verified Game build and content. Use a new folder without an `appdata` directory. [Worker setup](simulation.md)
3. Copy the last committed save into the fresh worker. Use the engine level assigned to the old folder.

```powershell
.\node.exe .\worker.mjs setup 'D:\Launcher\Game' 'D:\Worker-Recovered'
.\node.exe .\worker.mjs recover-save 'D:\Worker-Locked' 'D:\Worker-Recovered' l01_escape
```

The recovery command checks both native save hashes and any matching script-state hashes. It copies the current and retained previous generation for that level, together with their manifest. The source lock, mailboxes, and incomplete snapshot attempts remain in the old folder. Recovery never discovers, signals, or stops a process. A missing, corrupt, or changed committed save blocks recovery rather than replacing destination data.

4. Set the level's worker path in `server.cfg` to the recovered folder, keep `persistSimulation=true`, and start the server normally. Additional maps use `workerRoot/<level>`, so prepare a matching fresh path for the level you are replacing. Keep the old directory until you have verified the recovery. This copies worker state only. Restore the dedicated server's SQLite database separately if needed. [Backups](backups.md)

## Run the isolated recovery check

```powershell
node harness/worker-recovery.mjs
node --test test/worker-recovery.test.mjs
```

The harness runs the real supervisor, dedicated server, and worker lifecycle in a temporary loopback setup. It substitutes a disposable Node process for Monolith and deliberately leaves that fixture alive after its owner exits. The check verifies that the replacement server refuses the lock, recovery preserves both committed generations, and the normal worker startup receives the recovered load argument. It also checks that an incomplete snapshot stays untouched. This verifies the server's response to an orphan, while actual native process survival depends on how the server was launched.
