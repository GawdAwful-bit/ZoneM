# Native worker stash lifecycle

This private harness places one stock `inv_backpack` in a persistent Monolith worker in exchange for one exact `itm_backpack` lot already tracked by the server. It uses the normal world SQLite database and the container registry from `openContainers`. No game content is copied into the harness.

## Run the standalone live worker check

On Windows with an idle ZoneM-compatible Anomaly Game directory and a **new** worker destination, run the following from the repo root. Substitute the path to your source Game as needed.

```powershell
node harness/native-stash.mjs "E:/ZoneM/.local/Anomaly" "E:/ZoneM/.local/native-stash-live" --live
```

This provisions and launches an isolated Cordon worker twice. The test creates a separate `native-stash.sqlite` database inside the new destination and admits two simulated identities at the verified Rookie Village floor positions. The single backpack fixture exists only in that database. The check uses the trusted stash command dispatcher in-process with opaque sessions.

The runner exercises unauthenticated and wrong-owner placement, out-of-range placement, Bravo's allowed and denied reads, one exact backpack spend, and two fingerprinted live snapshots. It verifies the final shutdown save retained the latest live checkpoint, reopens SQLite, launches the worker from the saved world, and checks the same stash UUID and native position. A replay after restart must return that stash without issuing another placement or save.

The runner stops the disposable worker, closes the test channel and database, and removes its overlay when the worker has exited. It keeps the worker directory and saves for inspection. Read `native-stash-report.json` in that directory for checks, native box IDs, checkpoint generations and any failure. The standalone check launches a real worker and uses simulated identities. To exercise real client transport and game interaction, use the paired integration below.

## Stage the disposable worker

1. Provision a disposable worker using `provisionWorker(source, newRoot)`. Call `stageStashHost(root, { disposable: true })` before the worker's first launch. The returned cleanup function removes the overlay if it still matches the staged file.
2. Launch the worker through `startWorker(root, { level: "l01_escape", persist: true })` and wait for a ready population frame using the existing worker harness. Wrap its handle with `openStashWorker(host, { level: "l01_escape" })`. This creates an exclusive `stash-host-test.flag` with a fresh epoch in the worker mailbox. Close the channel during shutdown with `await channel.close()`. Preserve the staged script across a planned restart and create a new channel for the new worker process.
3. Use the same worker root and level on restart. The existing worker save machinery must produce both the native save and matching marshal sidecar. The stash uses the stock `alife_storage_manager` state and a name-checked per-object tag. No global game settings or stock scripts need editing.

The worker channel has one in-flight request and a short bounded queue. Commands and results have a private epoch, request nonce and complete `END` record. Lua uses ordinary reads and writes with no rename or remove calls. Preserve the mailbox output as test evidence. If a harness was forcibly interrupted, inspect leftover command and flag files only after the owning process exits. A new connection refuses a stale command or another owner's flag.

## Attach to the paired server

Construct `openStashWorld(db, { enabled: true, worldId, liveSession, placement, reachable, canSpend, workerFor })` on the world SQLite connection after `openWorld(db)`. Test-only code outside the production command set supplies these callbacks.

- `liveSession(handle)` resolves the actual authenticated server socket or an opaque generation tied to it. Return `{ active: true, characterId, pose }` only for a current, alive, admitted character. Exclude an ended, downed or traveling socket. Use the latest accepted server pose, including its level. Avoid player files, local engine IDs and incoming pose fields.
- `placement(live)` chooses the candidate on that level from server world data or a preverified test anchor. A nearby fixed anchor in Cordon is sufficient. The worker verifies static ground, a nearby level-graph node and a graph vertex belonging to the assigned map. The server rechecks reach to the resulting anchor before committing the spend.
- `reachable(live, target, action)` supplies the server-side geometry or preverified fixture policy for `place` and `list`. For example, use the assigned map collision check for the accepted pose and target within three metres. The adapter always checks level equality and three-dimensional distance separately before evaluating this policy.
- `canSpend(live, backpackId)` must approve exact custody of the backpack lot and reject pending delivery, projection, or other inventory use. Keep the first fixture as an approved, tracked single backpack in server custody. The helper consumes the ledger lot. The caller must reconcile or exclude any separately accessible client-native copy before opening the route.
- `workerFor(level)` resolves the current stable channel object for the assigned persistent worker. Update the mapping on restart. The helper checks channel identity after awaited native work where it exposes a result or commits a checkpoint.

Construct `createStashScene({ enabled: true, worldId, stashes, liveSession, onError })` from `src/stash-scene.mjs`. Pass the same world authority and session resolver used above. The adapter has no runtime dependency on the harness. The private server entry point must supply the world controller and the wrapped persistent worker explicitly. The ordinary server currently has no stash registration.

After the real `scene.update` accepts an incoming `scene` message, call `stashScene.dispatch(authenticatedHandle, message, frame)` from the same authenticated branch. Supply the actual socket or a newly issued server-owned generation tied to it, and use the server's latest accepted pose. An absent, invalid base, downed, or duplicate in-flight scene dispatch produces no asynchronous reply. Keep `liveSession` current through every `await` so a disconnect, zone transfer, or replaced socket cannot authorize a late spend or receive a late reply.

The optional scene field is `stash: { request, backpackId, revision }`. `backpackId` is a server-issued lot UUID, `revision` is its observed ledger revision, and `request` must be stable for the same intent across reconnects. Reject attempts to add identity, coordinates, item data, section, or native object IDs. Use any native menu signal only as intent for the exact lot already trusted by the server. The custody callback still has to prove that the mapped native backpack cannot be used a second time. It must never grant a lot based on a client report. Stock `item_backpack.UICreateStash:OnAccept` must be intercepted before its local spawn and release when exercising this server path.

`dispatch` returns `undefined` or a promise for an operation result. Send the usual scene frame immediately and handle the promise separately. Before writing a result, verify the socket is still the active admitted generation and can accept writes. Success is `{ type: "stash-result", request, ok: true, container: { worldId, level, containerId, revision }, position: { level, x, y, z } }`. The stable identity and anchor come from the committed world result. Native IDs, graph vertices, checkpoint stems, item details and internal errors are excluded. Failures use `ok: false` and a bounded `code`. Unexpected errors pass to the trusted `onError` callback and return `STASH_UNAVAILABLE` while the session remains eligible.

Use one outstanding placement request per character. Exact in-flight retries on the same socket coalesce, and conflicting inputs under the same request ID receive `STASH_REQUEST_CONFLICT`. Other work for that character and work beyond the eight-operation adapter limit receive `STASH_BUSY`. The server still owns its scene rate limit. If a reply is lost or a busy response arrives, retry with the original ID, lot and revision after a delay. Do not resubmit on every actor update after the operation has completed. On shutdown, stop admissions and `await stashScene.close()` before closing the worker channel and world database. In-flight authority calls may finish and their replies are suppressed.

The standalone fixture retains `stashTestCommand` with `{ type: "stash-test-place", request, backpackId, revision }` and `{ type: "stash-test-list", containerId }`. Listing still uses that trusted harness route and checks the second player's reach. The scene adapter only carries placement. Client mailbox serialization, response handling, named-stash UI integration, projection, deposits, and withdrawals remain separate work.

### Reference decisions

- **Vanilla PvP, pinned `39c7348`.** `xrServer_process_event.cpp` dispatches take/reject events. `xrServer_process_event_ownership.cpp::Process_event_ownership` checks current parentage, sender ownership, a living receiver and `OnTouch` before applying the existing entity and broadcasting. `xrServer_process_event_reject.cpp::Process_event_reject` detaches the existing child. `InventoryBox.cpp::OnEvent` mirrors parentage into the native menu. A search of this pinned match code found no Anomaly backpack deployment path. Apply its verified-entity and server-first ordering here by requiring the existing ledger lot and sending placement success only after world authority commits. Match-local entity IDs are unsuitable for ZoneM's persistent, multi-zone identity.
- **xrRazom, pinned `8fe4b7a`.** `xrr_patch_client.script::UICreateStash:OnAccept` forwards `PEER_STASH_DEPLOY` and releases the backpack on the peer. `xrr_rpc_pda.cpp::handle_peer_stash_deploy` forwards the supplied section, position, and graph vertices to `xrr_net_server.script::OnPeerStashDeploy`, which creates the host object and records the spot in marshal state. `xrr_container_sync.cpp::xrr_on_object_use` requests native contents, and `xrr_pda_stash.cpp::host_peer_emptied_stash` handles host cleanup. Adopt the host-created box and explicit request boundary. ZoneM chooses and verifies the anchor server-side, spends an authenticated exact lot, and withholds acknowledgement until the durable worker generation exists. The xrRazom deploy inputs and optimistic local release do not provide these guarantees.
- **Pinned Monolith `5bfd2f8`.** `InventoryBox.cpp::OnEvent` retains the native ownership/menu behavior, and the unpacked Anomaly `item_backpack.script::UICreateStash:OnAccept` creates `inv_backpack` before releasing the native backpack. Keep the existing worker's native create, tagging and snapshot path. The adapter adds no alternate item or box rules.

## Placement and recovery

- The server preflights the worker anchor. In a single SQLite transaction it verifies the exact backpack revision, ownership, section, whole-lot quantity, and lack of consumption, then records one depletion unit and journals the stable stash UUID. It consumes the exact lot because the existing depletion API allocates by section. The original lot remains available to the ledger for provenance.
- The worker latches the UUID in its marshal state before calling native `alife_create`. It tags and verifies the CSE by name, section, map and stable world/stash identity. A retry finds the same tagged object. An ambiguous creation already in the loaded native state stays unavailable.
- The server waits for two distinct snapshot calls before `openContainers.register`. A periodic save may coalesce with the first call. The second distinct generation was requested after the observed placement and first snapshot completion. The server reads back the same box after the snapshots and commits the registry and checkpoint marker together. Acknowledgement is safe to retry with the same request ID, backpack ID and revision.
- A failure before the SQLite write spends no backpack. A failure afterward leaves the paid placement pending. Retry the same request while the authenticated actor is within reach, or invoke trusted `stashes.recover(containerId)` using a pending row from `test_native_stashes` where `checkpoint IS NULL`. This preserves the consumed lot and stable UUID. An already published stash missing from a restored native generation fails closed. Restore its matching native save rather than creating a second box or issuing a refund from an ambiguous state.
- Numeric native IDs are local handles. The restart test compares the same stable UUID and current tag in the reloaded worker. If a later engine changes a native ID without updating saved entity state, the name and tag checks leave the stash unresolved.

## Inspect approved contents

The worker enumerates native ALife children with the exact box parent. It reports only children with `zonem_worker_stash_lot_v1` equal to `<worldId>:<stashUuid>:<lotUuid>` in the item's name-checked server-object state. A trusted future native transfer or projection adapter can write that tag after verifying custody. This lifecycle harness performs no deposits, withdrawals, fixture loot grants or native content seeding. A new stash is empty.

The server verifies a one-to-one match between the native report and current ledger items from `openContainers.list`. This test path supports ordinary single-object lots with no ammunition. Section and condition must match, and unmatched ledger lots or native children make the stash unavailable. Successful replies contain `container`, `position`, `nativeId`, the committed `checkpoint` stem and the verified `items`.

For the paired live check, place through Alpha, list from Bravo in reach, reject Bravo out of reach, and confirm exactly one spend and an empty native/ledger list. Restart the persistent worker, switch the channel, and list the same UUID from the test session. Repeat Alpha's placement request and confirm the same UUID and no second spend. Use the same SQLite world throughout.

```powershell
node --test test/stash-scene.test.mjs test/native-stash.test.mjs test/stash-world.test.mjs test/containers.test.mjs test/inventory.test.mjs test/depletion.test.mjs
```

The focused tests use SQLite and a mocked Lua 5.1 worker. The new scene test exercises real `createScene` validation and world authority through the adapter with opaque handles and a stub worker. A separate live Cordon run with the patched worker passed all six checks. The worker placed one native stash, published two checkpoints and reloaded it at the same position with the same UUID. A repeated placement spent no additional backpack. That prior run used two simulated identities and an empty container. The new adapter still needs a paired transport and native UI run.
