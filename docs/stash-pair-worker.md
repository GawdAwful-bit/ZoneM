# Paired stash worker fixture

This harness prepares one empty stock `inv_backpack` on a persistent disposable Cordon worker for the [paired client projection](stash-projection.md). Its two readers use the authenticated playtest admissions and their server-accepted poses. Only the worker materializes a backpack item or a stash. The fixture grants a single `itm_backpack` in its own SQLite ledger beside the private server database. The live database is opened read-only to check the world and character IDs. Keeping the lot in the fixture ledger prevents the playtest server's normal inventory delivery from seeing it, including on reconnect.

The separate `--stash-use` scenario uses `serverWorld: true` to place the stock box in the private server's own SQLite registry. Its setup lot belongs to a fixture character without a login account. [Launcher stash Use](stash-use-live.md)

The worker's existing custody transport binds that lot to its own native actor. The custody coordinator checks ALife, online object and inventory absence and requires two distinct worker checkpoints before authorizing a spend. The stash authority spends exactly one lot, creates and checkpoints the stock stash on the worker, and checks its native contents on every read. Each reader is scoped to its character, replica generation and stash ID. Loss of either test connection, an admission change or a departure from the shared view range invalidates reads. The sidecar and native checkpoint remain as evidence in the disposable run.

## Playtest integration

1. Provision a fresh worker root with `provisionWorker`, call `stageStashPairWorker(workerGame, { disposable: true })` and keep the returned cleanup callback. Start that worker with `persist: true`. Stage the [client projection fixture](stash-projection.md) in both disposable client roots before launch.
2. Wait for the worker to publish Cordon simulation and for both playtest clients to have authenticated welcomes, live replica mailboxes, server-accepted movement, and a native Cordon pose consistent with the server state. Pass the two existing `playtest.mjs` client records in Alpha/Bravo order. The `host` operand below is the object returned by `startWorker`. Use the private Node server's world SQLite path for `database`.
3. Keep the clients in view range while the runner reads and exercises native Use. Close the pair in a `finally` before stopping the worker. After the worker exits, run the staging cleanup. The worker and private evidence directories can then be handled as a disposable run.

~~~js
const pair = await openStashPairWorker({
  host: worker, clients, database, disposable: true, signal,
});
try {
  result.stashProjection = await runPairedStashProjection({
    peers: pair.peers, stashId: pair.stashId, disposable: true, signal,
  });
  result.stashProjection.fixtureDatabase = pair.fixtureDatabase;
} finally {
  await pair.close();
}
~~~

The Cordon spawns in `src/world.mjs::cordonSpawn` have a 2.20 m separation and identical height and z. Their midpoint is approximately `(-221.332565, -19.9432, -168.18204)`, 1.10 m horizontally from either spawn. The estimated camera-to-centre distance from each spawn is 1.78 m. Before opening custody, the fixture probes the native floor and graph vertices under the accepted midpoint and both feet. It requires a 0.60 m horizontal gap and at most 2.25 m from the estimated eye to the model centre. The runner checks the actual game camera, target and native ray results. If the private run has matching Cordon geometry, pass `geometry: loadGeometry(cordonGeometryDirectory)` for the additional preplacement static ray check.

If the default accepted poses fail the anchor preflight, use the warmed worker to find another layout near the stock spawns. Keep the client ordering the same during planning, checkpointing and re-admission.

~~~js
const plan = await planStashPairWorker({
  host: worker, worldId: clients[0].welcome.worldId, disposable: true, signal,
  poses: clients.map((client) => ({
    ...client.state.players.find((player) => player.id === client.id),
    level: client.actor.level,
  })),
  geometry,
});
~~~

For a plan with `reposition: true`, stop the private Node server and keep the worker running. Call `checkpointStashPairPoses({ database, plan, clients, disposable: true, serverStopped: true })` while the server is stopped. Start the same private server again and wait for fresh welcomes for the same characters and accepted native poses at the planned feet. Pass `plan` and the same `geometry` to `openStashPairWorker`. The helper checks the current accepted poses and floor again. It does not control the server restart or the client processes.

## Reference comparison

- CoP `xrGame/xrServer_process_event_ownership.cpp::Process_event_ownership` validates the sender and current parent, touches and reparents the native entity, then broadcasts the authoritative event. `ActorInput.cpp::CActor::ActorUse` and `InventoryBox.cpp::CInventoryBox::OnEvent` operate on real replicated boxes and inventory. ZoneM keeps ownership and the real box on the worker and runs two scoped read-only projections because each independent Anomaly client has its own ALife world. [Reference commits](references.md)
- xrRazom `xrr_net_server.script::OnPeerStashDeploy` creates the host stash from peer placement parameters and records its marker. `xrr_container_sync.cpp::xrr_on_object_use` requests native contents and `xrr_pda_stash.cpp::host_peer_emptied_stash` removes the marker and host object before broadcasting removal. This fixture reuses the stock host stash lifecycle and selects its anchor from accepted poses and worker probes. It requires a persisted lot retirement before placement. [Reference commits](references.md)
- Pinned Monolith `alife_simulator_script.cpp::CALifeSimulator__release` releases offline objects immediately and queues `GE_DESTROY` for online objects. `level_script.cpp::vertex_id` and `vertex_position` expose native navigation for the existing stash-host probe. These paths account for the deferred retirement observation and the separate native floor evidence. [Reference commits](references.md)

## Evidence and limits

`node --test test/stash-pair-worker.test.mjs test/stash-world.test.mjs test/stash-custody.test.mjs test/custody-live.test.mjs test/stash-projection.test.mjs` passed 24 focused tests. The paired worker tests combine a disposable SQLite database with simulated worker replies. They cover stage rollback, one custody retirement, the spend ordering, two matching reads, denial after scene rollover, unexpected native contents, unchanged live inventory, incompatible accepted poses and a private reposition. The associated custody, worker and projection tests cover the mailbox formats and Lua driver behavior.

A [live two-client run](stash-projection.md) passed both native camera and floor checks with the worker and both experimental clients. The paired scenario covers a checkpointed empty stash projection and denies local interaction. Shared contents, pickup and withdrawal through a gameplay inventory menu are outside this fixture.
