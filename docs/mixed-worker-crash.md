# Cordon and Garbage hard-stop recovery trial

This opt-in Windows harness runs a disposable dedicated controller, two stock Anomaly workers and 2–32 synthetic TLS participants. It adds the simultaneous native worker loss case to the [mixed controller hard-stop trial](mixed-hard-stop.md). The CLI uses the production dedicated server and worker modules. The existing playtest and supervised startup retain their current defaults.

Run from `E:\ZoneM` with two separate, closed, disposable Anomaly 1.5.3 `Game` trees under `.local`. Use the stock marshal-capable build that passed the [single-worker trial](worker-crash.md). Substitute the names of the disposable trees below. This command starts the native workers.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/mixed-worker-crash.mjs --live --cordon .local/cordon-source/Game --garbage .local/garbage-source/Game --players 8
```

The runner creates `.local/temp98/mixed-worker-crash-*/`, with a new TLS identity, generated accounts and a new SQLite world on `127.0.0.1`. It provisions both copies using `provisionWorker`, which can hard-link large packed databases that the worker treats as read-only. Mutable game files, appdata, locks and saves stay in the new worker directories. Sources must be physical directories on the workspace volume, outside the run root and free of worker locks and launcher settings backups. The harness monitors actual free space through `watchSoakStorage` and checks the 8 GiB system and 2 GiB run reserves at staging and cut boundaries. It refuses either boundary at or below the reserve. The driver caps the trial at 20 minutes, with separate deadlines for startup and cleanup.

## Evidence required

1. Admit the cohort over TLS with one half starting on each native map. The initial SQLite world has a private character ID for each account, assigned to Cordon or the stock Cordon-to-Garbage arrival. Movement and acknowledgments use the normal client protocol.
2. Select an ordinary stock stalker squad on each worker. The fixture uses the [existing squad probe](../harness/squad-world.script) and a distinct random marshal tag per map. It records the squad and commander IDs, group section and every member ID, name and section. It takes one live snapshot per map, requires the matching `marshal` receipt, hashes the real `.scop` and `.scoc` files, binds the exact manifest bytes, and observes the same squad and advancing population after the snapshot. The controller's own periodic worker snapshot requests are fenced for this trial.
3. Acknowledge four movement steps for every peer and read the final committed character poses from SQLite. Before interruption, require both owned native handles and both intact checkpoints. Pending snapshot, quit, final-save receipt, error or cleanup artifacts stop the cut. The parent drains new worker RPCs and issues forced termination to its dedicated child and both native child handles. No PID argument, task-name lookup or signal to an existing installation is used. The parent reaps the original workers only after their close events and requires unchanged checkpoint bytes and a released lock on each map.
4. Restart the controller against the same SQLite world and replace each worker once. The harness requires each exact save stem in the native load argument and a fresh worker epoch. It clears the prior roster output and gives the replacement only the original map and tag with a read-only restore command. Each replacement must independently report the saved commander and member roster twice and emit advancing population. If the replacement cannot prove its load and roster, cleanup preserves the prior checkpoint.
5. Require all original sockets to close. Rejoin the roster with fresh sessions, verify every welcome against the committed world ID, character ID, map and full pose, and require each account exactly once in the new live roster. Every peer must accept a fresh sequence-one movement after rejoining. After all checks pass, the replacement workers may save during ordinary cleanup.

`report.json` records the prior checkpoint hashes, stock roster with its native tag and worker epoch, individual abrupt exits, verified load arguments, recovered stock rosters and population sequences, and exact player checkpoint and rejoin counts. A refusal includes the failed check and any cleanup error. Keep the report, generated credentials and private saves out of git.

## References and verification

- CoP `xrServer_CL_disconnect.cpp::OnCL_Disconnected` schedules the match disconnect event. `xrServer.cpp::Update` and `SendUpdatesToAll` continue the live match replication. The local references have no persistent two-map match process checkpoint. [Pinned copies](references.md)
- xrRazom `xrr_net_manager.cpp` releases the disconnected peer's proxy and ID lease. `xrr_peer_db.cpp::XrrPeerDb::save` stores peer state alongside a host save and `xrr_peer_proxy.cpp::restore_peer_session_state` restores it after admission. That path uses one native host and peer identities. ZoneM's disposable dedicated trial uses independent ALife workers and SQLite accounts. [Pinned copies](references.md)
- Monolith `alife_storage_manager.cpp::CALifeStorageManager::load` restores the ALife object registry with its saved IDs. Anomaly `alife_storage_manager.script::CALifeStorageManager_load` restores the `.scoc` marshal companion. The trial verifies both files and uses the existing load path and stock squad callbacks. [Single-worker native evidence](worker-crash.md#native-result)

Focused tests use a real private TLS controller and simulated worker handles with native-format evidence files. They cover exact restart and rejoin, separate tagged map rosters, save fencing, missing and same-size corrupt evidence, wrong save stems, substituted roster members and wrong-world admission. They do not exercise the Anomaly executable.

## Native result

One Windows trial stopped the dedicated controller and the Cordon and Garbage workers without final saves. Each replacement loaded the original verified save pair, reported a fresh epoch and recovered its tagged three-member squad. The eight simulated TLS participants disconnected, rejoined in the same world with their original character, level and committed position, and all eight resumed movement with fresh sequence numbers. The system drive stayed above 21 GiB free for all 70 storage samples. This run does not measure long-load performance, native client rendering, travel or recovery from writes that had yet to commit.
