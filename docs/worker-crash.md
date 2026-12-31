# Native worker crash and supervised recovery

Run from the ZoneM checkout on the Windows game host. Use a quiescent,
disposable Anomaly Game source and a new output directory with an existing
parent.

```powershell
node harness/worker-crash.mjs --live --source .local/garbage7 --root .local/worker-crash35
```

The harness provisions one private Cordon worker and starts a loopback
dedicated server under the normal supervisor, configured for one retry.
It uses the [stock squad probe](squad-world.md) to tag an existing squad
and waits for an automatic marshaled save after the tag is present.
It verifies both checkpoint hashes and confirms that population frames
continue advancing after the save.

The disposable dedicated process terminates only its directly owned native
child via the child-process handle. The crash is permitted only while the
committed manifest still matches and the snapshot request, shutdown request
and cleanup journal are absent. No save is requested for the crash.

The check requires the native child to exit abnormally, the dedicated
process to recognize the loss and release its worker lock, and the original
manifest to remain unchanged. The supervisor restarts the dedicated
process once. The replacement worker must receive the exact committed
generation in its native load argument and publish advancing live
population frames. The squad probe must recover the tagged commander and
roster from that save. A final graceful shutdown must commit a new verified
generation and release the worker lock.

The run retains `report.json`, `crash-events.jsonl`, `supervisor.log`, the
dedicated log and the private worker directory. A natural roster change can
fail the identity check. Ctrl+C requests cleanup through the private
supervised setup. Reuse the source only for a new output directory.

This case differs from [recovering a worker orphaned by a server crash](worker-recovery.md).
Here the native child dies first and the original dedicated process is
still available to clean up its worker. Interruptions during a save are
covered separately by worker lifecycle tests.

```powershell
node --test test/worker-crash.test.mjs test/worker-recovery.test.mjs test/worker.test.mjs test/squad-world.test.mjs
```

The worker-crash integration test starts the real Node supervisor and
dedicated server. It replaces Anomaly with a disposable Node child that
implements the save and population mailboxes, and shortens the fixture's
snapshot timer. It still terminates a real child process and verifies the
supervised restart. The full command above leaves the scheduler at 30
seconds and uses the provisioned native executable.

## Native result

A patched DX11 Cordon worker lost its process after the 30-second automatic snapshot. The dedicated process detected the exit and stopped with an error. The supervisor relaunched it once. The replacement loaded the last committed generation, recovered the tagged three-member advanced squad and its original commander, and resumed publishing population frames. The new loopback listener was ready about 36 seconds after the failed worker was detected. Final shutdown completed cleanly. No clients were present. Changes made since the checkpoint can be lost.
