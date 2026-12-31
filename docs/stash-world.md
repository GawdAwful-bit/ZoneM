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

At the authenticated dispatch point in `src/server.mjs`, wire the private harness explicitly to `stashTestCommand(stashes, authenticatedHandle, message)`. Use the actual socket or its server-created session capability for the handle. The current production server has no stash command registration. The paired harness can add this guarded dispatch while it has access to the server connection's `player`, accepted pose, down/travel state and active sockets. Bound request rate and lifetime at that dispatch. The existing synchronous module command route is unsuitable for asynchronous worker snapshots.

The two supported private command bodies are `{ type: "stash-test-place", request, backpackId, revision }` and `{ type: "stash-test-list", containerId }`. The place command has no client-selected coordinates, native IDs, character ID or world ID. The list works for a second admitted player with the same local reach and geometry checks. Keep the worker mailbox private to the server process.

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
node --test test/native-stash.test.mjs test/stash-world.test.mjs test/containers.test.mjs test/inventory.test.mjs test/depletion.test.mjs
```

The focused tests use SQLite and a mocked Lua 5.1 worker. A separate live Cordon run with the patched worker passed all six checks. The worker placed one native stash, published two checkpoints and reloaded it at the same position with the same UUID. A repeated placement spent no additional backpack. This run used two simulated identities and an empty container. The paired player UI, deposit and withdrawal are separate checks.
