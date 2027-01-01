# Controller stalls during outbound travel

Both delayed ticks in the 32-session trial occurred during the synthetic player's outbound Cordon-to-Garbage legs. The archived controller records distinguish late starts from callback work.

| Epoch and tick | Start lateness | Callback work | Possible observation interval |
| --- | ---: | ---: | --- |
| 0, tick 3632 | 91.701 ms | 0.633 ms | 108,741.05–109,841.69 ms |
| 1, tick 830 | 101.105 ms | 0.894 ms | 345,233.67–346,228.27 ms |

The most likely source of the 65.240 ms `fsyncSync` at 109,220.263 ms is the local admin player-list publisher. The protected trial enables local administration, and `dedicated/admin.mjs::publishPlayers` replaces its player-status file every second using `temporaryWrite` and an explicit descriptor flush. Controller flushes began at 108,202.17, 109,220.26 and 110,226.30 ms, consistent with that cadence. In this controller-crash harness, native save and snapshot calls go to the reporter, while the controller has NPC combat disabled. The archived descriptor was labelled only `other-file`, so the publisher remains a candidate. The controller recorded a 96.387 ms timer delay with zero main-thread CPU time in that sampled interval.

The 50.543 ms `readFileSync` at 345,620.928 ms is consistent with the controller's 50 ms native population poll in `src/simulation.mjs::tick`. It occurred while the second Garbage worker was still becoming ready. The same controller recorded another 15.619 ms mailbox read at 345,675.909 ms and a 96.918 ms timer delay overlapping the first read. The old probe did not distinguish Cordon's population frame, a Garbage poll before publication, or another worker mailbox. The sub-millisecond tick work and coarse observation intervals provide no basis for changing mailbox ordering or save durability.

## Operation labels for a repeat

The preload retains fixed labels such as `population-frame`, `admin-temporary`, `admin-player-report` and `save-cleanup-journal` for slow operations. Descriptors inherit recognised file kinds from open until close. A slow mailbox error can record an allowlisted code such as `ENOENT`. When a synchronous write calls an instrumented flush, the measured `syncMs` stays inside the write span. The analyzer reports operation duration separately from overlap and accepts the prior probe format. Paths, player data, stack text and file contents stay out of the probe output. The instrumentation does not change how any file is read, flushed or published.

CoP's `xrServer::Update` places delayed packets and game events before its update broadcast. xrRazom keeps level readiness and peer save state in separate transition hooks, including `xrr_on_alife_save`. Pinned Monolith marks `CALifeStorageManager::save` as native I/O. ZoneM runs the native worker separately from the Node controller and keeps the reporter's work separate in this fixture. The probe retains the process and operation label at those boundaries. [Pinned references](references.md) · [Tick phases](tick-phases.md)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/mixed-stall-probe.test.mjs test/mixed-stalls.test.mjs
node harness/mixed-stall-attribution.mjs artifacts/playtest-1798819794052/mixed-soak.ndjson .local/temp98/stall-probe-388 --gap-ms 500
```

Eight focused tests passed, including an actual disposable admin player-list publication, a nested manifest flush and a failed mailbox read. The archived analysis reproduced both late starts. If a repeat identifies the periodic player-list publisher, the first candidate is a single in-flight asynchronous refresh that preserves the flush, atomic replacement and shutdown epoch check. A confirmed population-read delay would warrant its own ordering and authority regression before changing that poll.
