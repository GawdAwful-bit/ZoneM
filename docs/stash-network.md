# Opt-in stash placement over TCP

The source server can accept a placement request on an authenticated playtest scene. It uses the accepted server pose, an allowlisted account, and the existing SQLite-backed stash authority. The normal server ignores the optional stash field unless enabled. The default dedicated package and its configuration do not enable or load this path.

## Start a private source server

Pass an explicit option to `startServer` in a private harness. Use a real destination file for `dbPath` and keep the existing persistent playtest enabled. The authority and character stores open the same SQLite world file through separate connections. The server obtains the world ID from its character store and supplies it to the authority. It exposes no database, worker, or policy choice to peers.

```js
import { startServer } from '../src/server.mjs';
import { openStashWorld } from './stash-world.mjs';

const server = await startServer({
  ...trustedServerOptions,
  dbPath: testWorldDatabase,
  playtest: true,
  persistCharacters: true,
  stashPlacement: {
    enabled: true,
    playerIds: ['alpha', 'bravo'],
    openAuthority: openStashWorld,
    placement: selectValidatedAnchor,
    reachable: checkServerReachability,
    canSpend: verifyExclusiveBackpackCustody,
    workerFor: getPersistentStashWorker,
  },
});
```

- `playerIds` limits participation to named, authenticated accounts. Existing account or profile authentication, duplicate admission, bans and scene validation still apply.
- `placement(live)` selects a candidate using trusted world data. `reachable(live, target, action)` must approve server-side reach and geometry. Use the stock map data or the small preverified anchor policy of a disposable fixture. The authority also checks map equality, three-dimensional distance, native floor and graph, and the approved position after preflight.
- `canSpend(live, backpackId)` must confirm exact exclusive custody for the authenticated character after ruling out pending grants, native copies and competing use. The authority independently checks lot ownership, stock section, one-unit quantity, revision and prior consumption in SQLite. The transport never credits a lot.
- `workerFor(level)` returns the stable channel object for the currently assigned persistent worker. Replace it on worker restart. The world authority waits for the worker's native placement and snapshots before publishing the container. [Native worker lifecycle](stash-world.md)
- Keep the worker channels alive until `await server.close()` resolves. Shutdown invalidates sessions, drains outstanding placement work, then closes both database connections. A paid operation can finish without a reply to the departing socket.

For `placement`, `reachable` and `canSpend`, `live` contains `{ active, id, characterId, pose }` from the admitted socket. `pose` is a copy of the current accepted server position. Do not derive policy decisions from incoming scene coordinates, native IDs or client inventory claims. The optional authority factory is a synchronous, trusted composition point. Supply `openStashWorld` to use the existing worker and ledger implementation.

## Frames and recovery

Add `stash: { request, backpackId, revision }` to a normal scene frame for placement. `request` is a stable idempotency key, `backpackId` identifies an existing ledger lot, and `revision` is its observed revision. The route also accepts separate authenticated discovery and read intents. [Stock stash reads](stash-view.md)

The normal scene response is sent first. A successful asynchronous `stash-result` echoes the request and carries the canonical container identity and position. It does not carry the worker's native ID, graph vertices, checkpoint stem or local inventory. A failed placement uses `ok: false` and a bounded error code. An invalid base scene, suspended session or account outside the allowlist receives no stash response.

The stash handle belongs to the active socket and level visit. Leaving a map invalidates the handle even if the same player comes back before the worker reply. Disconnect and downed state also block authorization and delivery. Retry uncertain placement outcomes with the original request, lot and revision under the current admitted session. The authority can replay a committed placement and continue a paid pending placement without a second spend. The read adapter uses the same handle to recheck reach before returning current worker contents. The player-owned native custody provider and stock menu connection remain open. [Client adapter](stash-client.md) · [Stock stash reads](stash-view.md)

## Reference comparison and evidence

- **CoP PvP `39c7348`** dispatches inventory events in `xrServer_process_event.cpp`. `Process_event_ownership` checks sender and existing parentage, calls `OnTouch`, migrates ownership and broadcasts. `Process_event_reject` detaches the child and broadcasts; `Process_event_destroy` handles child cleanup. The receiving `InventoryBox.cpp::OnEvent` applies the native parent and updates its menu. ZoneM adopts its authority-before-receipt ordering. Match-local parents and object IDs do not substitute for the character's durable lot or stash UUID.
- **xrRazom `8fe4b7a`** routes an upstream level message in `xrr_msg_table.h` and `xrr_rpc_pda.cpp::handle_peer_stash_deploy`. `xrr_net_server.script::OnPeerStashDeploy` creates and tags the host object from the requested section and placement. `xrr_rpc_join.cpp` calls `invalidate_stale_stash_anchors` when rejoining; `xrr_pda_stash.cpp::host_peer_emptied_stash` handles retirement. ZoneM uses a host-created object and a visit-scoped request handle. Trusted server placement and an exact persistent SQLite spend replace the peer-supplied anchor and optimistic local spend.
- **Pinned Monolith `5bfd2f8`** still dispatches the native `GE_TRADE_BUY` and `GE_OWNERSHIP_REJECT` events and adjusts the box contents in `InventoryBox.cpp::OnEvent`. The existing ZoneM worker owns native materialization and snapshots. The network integration adds no engine changes or new stash mechanics. [Pinned references](references.md)

Run the focused suite from the checkout.

```powershell
node --test test/stash-network.test.mjs test/stash-scene.test.mjs test/stash-world.test.mjs
```

The TCP tests use ephemeral loopback addresses, real server admission, scene validation, and the real stash authority against disposable SQLite files. The worker channel is simulated for the checkpoint and interruption tests. The tests cover disabled mode, authentication, account allowlisting, server pose versus submitted fields, wrong-owner and stale-revision denial, custody denial, commit-before-receipt, reconnect replay, disconnect and travel invalidation, and shutdown drain.

Recheck both implementations and Monolith under [AGENTS.md](../AGENTS.md) before follow-up work. Keep the reference findings and focused evidence in the linked roadmap notes, exclude game data and private run state from commits, and preserve notices for any reused upstream work. The next live run should use the guarded source-server option with the worker staged in a disposable game and verify client transport and custody separately.
