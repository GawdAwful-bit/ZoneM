# Private paired stash Take setup

The paired worker fixture places the existing empty stock stash, then seeds one tagged stock `bandage` into that exact native box. The setup lot belongs to the private fixture character and the stock copy is verified through both admitted worker reads before the box is published to the two player clients. The paired server allows only its two private accounts. Placement requests from the player route stay disabled.

## Runner integration

1. Copy the fresh server package into the disposable runner directory. Build it from the version that includes `stashPlacement.withdrawals` and stash gear receipts in persistence. Run `stagePrivateStashScene(root, { disposable: true, take: true })` before importing its entry point. This stages the scene, claim coordinator, and claim scene modules only in the private copy. The public configuration needs no change.
2. Create `privateStashUsePolicy(playerIds, () => stashNetwork, { take: true })` before starting the private TLS server. Start with `stashNetwork` undefined and pass that policy as `stashPlacement` to the existing dedicated in-process `run`. It supplies `withdrawals.enabled`, `nativeFor` and `bindAuthorization`. The server binds its current coordinator authorization on startup. There is no second claim authority for live client commands.
3. Provision the worker as in `--stash-use`. Before starting it, stage `stageStashPairWorker(workerGame, { disposable: true, take: true })`. After both launcher admissions are stable and the native Cordon plan is verified, call `openStashPairWorker` with `serverWorld: true`, `take: true` and `authorizeTake: stashPlacement.authorizeTake`. Assign `stashNetwork = pair.network` only after it returns. `pair.take.expected` is the public stock snapshot with no worker-native IDs. `pair.network.workerFor` serves the existing production read. Its `nativeFor` uses the claim transport on the same worker and box.
4. Feed each launcher's `onEvent` to its own `observeStashTake()` starting before either panel is opened. Pass `stashView: { disposable: true, take: true }` to each private launcher. Drive existing Use and the stock single-item gesture from the native probe, and synchronize the Take gestures after both panels display the same bandage. Preserve the normal `native` and `stash-result` events. `pair.take.verify([alphaObserved, bravoObserved], { signal })` needs one Take request from each launcher and both earlier approved `view` responses. Keep both games admitted and within reach while verification runs.
5. Keep the worker and private database alive through verification. Clear `stashNetwork` in the pair's `finally` block to close admission for worker requests. Await `pair.close()` to drain outstanding worker operations, then stop the worker before removing staged scripts. Ordinary `--stash-use` uses the same teardown and its established empty fixture.

```js
let stashNetwork;
const stashPlacement = privateStashUsePolicy(clients.map(c => c.id), () => stashNetwork, { take: true });
stagePrivateStashScene(root, { disposable: true, take: true });
const removeWorkerOverlay = stageStashPairWorker(workerGame, { disposable: true, take: true });

// After starting the private server and worker, admitting both clients, and planning their positions.
const pair = await openStashPairWorker({
  host: worker, clients, database, disposable: true, signal, geometry, plan,
  serverWorld: true, take: true, authorizeTake: stashPlacement.authorizeTake,
});
stashNetwork = pair.network;
// The native probe uses pair.take.expected to check both rendered stock panels.
result.stashTake = await pair.take.verify(clients.map(c => c.stashTakeObserved), { signal });
```

Run `--stash-take` using a freshly built private server package with `WorkerWindow.exe`, two disposable custom-engine launcher packages with matching Take support, and a clean game source for the worker.

```powershell
node harness/playtest.mjs --native --background --stash-take --worker CLEAN_GAME --server SERVER_PACKAGE --alpha CUSTOM_ALPHA --bravo CUSTOM_BRAVO
```

The verifier requires the same stash UUID, stash revision, lot ID and lot revision in both launcher requests. It accepts one authoritative Take and one recognized contention refusal. The private worker checks that the original lot remains uncredited during retirement, observation and both checkpoint calls. Afterward, the verifier checks the same empty native box, one changed owner, one committed claim, one acknowledged gear delivery, and an in-process replay through the production claim coordinator. That replay uses the original request and current admitted character and must perform no native read or release. Native recipient inventory counts and real key input remain the gesture probe's evidence. A TCP replay of the Take intent is outside this verifier.

## Reference decisions and verification

- **CoP PvP `39c7348`.** `xrServer_process_event_ownership.cpp::Process_event_ownership` checks the sender, destination and item parent before applying ownership and broadcasting. `InventoryBox.cpp::OnEvent` applies the native child membership. The paired fixture uses one worker-held item and one server owner as the corresponding authority checks. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_rpc_npc_trade.cpp::xrr_handle_container_intent` derives the taker from the sender. `xrr_container_intent.cpp::xrr_apply_container_take` resolves contenders against the exact holder and item, then transfers only to a real avatar. ZoneM's independent native games use the same exact-item contention boundary, with a verified removal, acknowledged recipient projection and SQLite receipt. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `alife_simulator_script.cpp::CALifeSimulator__release` queues destruction for online objects. The paired fixture reuses the existing verified claim worker and keeps its checkpoint and exact absence checks before accepting the recipient credit. [Pinned references](references.md) · [Native worker trial](stash-claim-worker.md)

```powershell
node --test test/stash-take-worker.test.mjs test/stash-pair-worker.test.mjs test/stash-use-live.test.mjs
```

The focused tests use real SQLite and the server's scene and gear modules with simulated worker and launcher events. The paired runner waits for both stock panels to open before invoking the stock single-click and double-click handlers for the displayed bandage cell. It checks both original sets of inventory objects by ID, section and name. The winner must show exactly one new bandage and the rival must retain the same items after reward acknowledgement. Tests reject a different lot, double rewards and reversed recipients. This exercises the dialog callbacks directly. Physical pointer routing still needs a separate check. The live trial remains pending. Existing standalone native claim evidence covers worker retirement and ledger ownership separately. Recheck the pinned references before integrating and keep stock data and private run files out of Git. [ZoneM workflow](../AGENTS.md)
