# Mixed native soak with an abrupt controller exit

Add `--mixed-crash` to the private Cordon/Garbage mixed playtest. Use the existing packaged server, two disposable installed clients and two stopped worker source directories. Keep the worker sources on the report volume. The crash run provisions its own Cordon and Garbage roots under the playtest report. The normal mixed storage watchdog, relay, synthetic load, frame sampling, native usage sampling, protected-observer option and travel checks all remain active. The extra controller RSS and CPU counters appear as `controllerProcess` in the soak trace.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/playtest.mjs --alpha .local/alpha --bravo .local/bravo --server .local/server `
  --worker .local/cordon --garbage .local/garbage --native --lag --compact --background `
  --mixed 32 --mixed-seconds 7500 --mixed-trips 5 --mixed-protect --mixed-crash
```

As in the coordinated run, the shared relay interruption is at the halfway point and the controller failure is at two-thirds. Use either `--mixed-crash` or `--mixed-restart` in a run. The crash fixture requires the two-map path with persistent, private TLS settings and ordinary native simulation. It rejects enabled native loot receipts and NPC combat for this trial.

## Process and checkpoint boundaries

The playtest starts the packaged dedicated controller as its own Node child. The controller uses the existing managed-zone code. A child-only module hook delegates its native worker starts, snapshots and stops to the parent over a private IPC channel. The parent owns the actual worker handles and only accepts requests for the freshly provisioned map roots. Neither the parent nor the controller looks up a process to terminate by PID.

At the scheduled failure, the harness forcibly exits the controller and waits for process close. It sends no graceful controller stop first. The two game clients and TLS relay survive. The playtest parent then asks each resident native worker it owns to save and shut down through the existing worker API. A worker that has never started is first created by normal zone admission. Each resident worker must publish a new manifest and its native save files must match the manifest metadata. The existing worker startup verifies the actual save digests before loading. A failed graceful stop, missing or invalid file, or unchanged manifest refuses the startup. The report includes the before-and-after manifest evidence and refusal reason. The harness preserves the worker directories and holds the old port closed on refusal.

After verifying the committed SQLite world ID and each participant's character and position checkpoint, the runner starts a new controller on its original port in the same private server root. Existing mixed-soak checks still require stale socket closure, an empty synthetic roster on human rejoin, matching human identities, new streamed state, scenes and motion, synthetic readmission, and cleanup. The crash variant also checks every returning welcome against the exact committed world, ID, level, position and yaw. Game poses may subsequently change through normal movement. The native worker checkpoint is from the graceful stop after the controller died. The SQLite checkpoint is the last committed controller state before failure.

A successful run records `mixedCrash.hardExit`, `workerCheckpoints`, `workerBoots`, `playerCheckpoint` and `verifiedWelcomes` in `report.json`. `mixed-soak.ndjson` retains the ordinary restart timing and telemetry. A refusal is a failed trial with `mixedCrash.refusal`, even when it demonstrates the correct checkpoint guard. Normal mixed budgets remain in force. A cold startup that exceeds those budgets fails with its observed evidence.

## References and verification

- CoP `xrServer_CL_disconnect.cpp::OnCL_Disconnected` queues the player disconnect and migrates or tears down owned match entities. `OnCL_Connected` starts fresh match admission. Pinned Monolith preserves those paths. A hard process exit bypasses their orderly cleanup, so the harness requires fresh controller admission from committed state. [Pinned references](references.md)
- xrRazom `xrr_net_manager.cpp` releases outgoing proxy leases, and `xrr_peer_proxy.cpp::restore_peer_session_state` rebuilds state for the new session. `XrrPeerDb::save` retains peer data alongside the host's save. ZoneM keeps native map checkpoints separate from persistent SQLite character identities. [Pinned references](references.md)
- ZoneM's managed `startWorker` and `worker.stop` already verify and publish native saves. The [orphan recovery procedure](worker-recovery.md) requires separate proof when the ordinary dedicated process owns workers directly. Keeping these test-only worker handles with the playtest parent avoids having to adopt a stale process or remove a lock.

`node --test test/mixed-hard-stop.test.mjs test/mixed-crash.test.mjs test/mixed-soak.test.mjs test/soak-storage.test.mjs` passed 17 focused tests. The new tests use real loopback TLS controller children with lightweight worker fixtures. They prove a moved SQLite checkpoint, hard exit and stale socket closure, cold relaunch from two new checkpoint manifests, and fail-closed refusal when one manifest is missing. The existing tests cover the coordinated mixed route and the disk guard. The 180-second native Windows pilot passed all 25 checks with two DX11 clients and 30 simulated player connections. The shared relay outage recovered in 5.08 seconds. Forced termination of the owned Node child produced a hard exit, two new verified native checkpoints and 32 exact character welcomes in 30.34 seconds. The original and replacement server lifetimes accepted 19,571 and 5,652 moves respectively with no rejections, skipped snapshots or tick overruns. Both games completed the subsequent Cordon–Garbage round trip. The longest tick in the replacement controller was 30.71 ms, including 30.53 ms in the player checkpoint. A simultaneous loss of all workers remains outside this test.

Recheck the pinned references and stock paths on each follow-up under [AGENTS.md](../AGENTS.md). Keep private checkpoints, game assets, reports and accounts out of Git.
