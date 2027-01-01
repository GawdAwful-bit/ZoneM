# Managed stock backpack placement

The private placement adapter connects Anomaly's **Create Stash** dialog to ZoneM's existing server placement authority. The dialog identifies the selected native backpack. An independent delivery binding connects that exact object to an existing `itm_backpack` lot, including its owner, process, native name and revision. Host policy selects the anchor. The native worker creates the empty stock `inv_backpack` after the ledger accepts the spend.

The opt-in overlay retains the stock context menu and dialog. It closes the managed dialog when the player accepts, and displays the stock success message after the server confirms the checkpointed stash. Managed Quick Release stays blocked because the stock action also moves loose inventory into the new box. The new adapter has no item grant, inventory search, local stash creation or local marker path. An untracked backpack gives the server no authorized request.

## Wire the disposable playtest

1. Generate the loose overlay with `stashPlacementOverlay({ disposable: true, stock, scene })`. Use the verified extracted Anomaly backpack script and the pinned ZoneM scene script. Omit either argument to read the same pinned defaults as [the existing stash transport](stash-client-transport.md). Stage the generated `zonem.script` in the disposable launcher payload and the installed game. Stage the other returned scripts in that game's loose scripts directory. Before game startup call `armStashClientTransport(mailbox, { disposable: true })`. Keep the returned cleanup until shutdown.
2. Open the same private world SQLite file used by `startServer`, after initializing its world schema. Construct `openStashPlacement(db, { enabled: true, disposable: true, worldId, ownerFor, exclusive })`. The trusted `ownerFor(binding)` returns the owning game's stable private transport object. The transport supplies `retire(command)`, `observe(command)` and `checkpoint(command)`. Route these to the process bound to the original generation and process epoch. Expose the retire authorization to Lua only while the transport executes the exact command issued after the durable custody reservation. A checkpoint returns `{ stem }` for a validated save and matching marshal state **from the owning game**. The placement worker's saves apply to the box.
3. In the independently trusted owning game, attach `zonem_stash_placement.attach({ enabled = true, disposable = true, session = trusted_session, authorize = exact_private_command, delivery = approved_delivery })`. The session includes `worldId, characterId, generation, processEpoch, run` and is tied to the owning actor. `approved_delivery(opaqueDelivery, session)` resolves only a current unique delivery from the existing ledger, with `backpackId, revision, section, count, ammo`. From the trusted materializer call `driver.bind_delivery(opaqueDelivery, exactCreatedCse)` synchronously with the original CSE. Read back native ownership, acknowledge the existing delivery, and pass its returned binding to `placement.registerProjection(owner, binding)`. The server checks the lot's actual owner, projected run, revision and unspent status. A dialog event has no registration path.
4. The caller's `exclusive(binding)` verifies the one tracked copy and excludes restore, transfer and alternate deliveries. Check `placement.holds(backpackId)` before allowing any conflicting projection or operation after reservation. Keep the fence on uncertain outcomes. For a replaced process, require verified checkpoint recovery or independent proof of exclusion of the old copy before honoring a replay. An ordinary remote Lua mailbox cannot provide this trust.
5. Set the server and client options below. Use one private journal file per client, outside its mailbox. Stop bridge polling, await `linked.close()`, then close the caller-owned database after server shutdown. Keep the journals and worker checkpoints together with the disposable run evidence.

```js
const placement = openStashPlacement(ledger, {
  enabled: true, disposable: true, worldId, ownerFor, exclusive,
});
const server = await startServer({
  ...privateServerOptions,
  playtest: true,
  persistCharacters: true,
  stashPlacement: {
    enabled: true,
    playerIds: [trackedTestPlayer],
    openAuthority: placement.openAuthority,
    canSpend: placement.canSpend,
    placement: trustedAnchorPolicy,
    reachable: trustedReachPolicy,
    workerFor: persistentWorkerForLevel,
  },
});

const linked = openStashPlacementBridge({
  disposable: true,
  journalPath: privateStashJournalPath,
  resolveCustody: placement.resolveCustody,
  unsubmittedPlacement: placement.unsubmittedPlacement,
});
const bridge = startBridge(mailbox, config, { stash: linked.stash, onEvent, onError });
```

After the tracked backpack is visible in the actor's inventory, use its ordinary context action and accept the dialog. The native hook emits the stock object's identity through the existing scene transport. The independent custody path retires that object, observes ALife, online and actor inventory absence, and requires two distinct owning-game checkpoints. The bridge sends the existing three-field request `{ request, backpackId, revision }`. The server checks the current session, its reach and the exact retired request before submitting to the stash worker.

## Receipts and recovery

`openStashPlacementBridge` records the request in the existing private stash journal as soon as exact retirement is proved. Pending requests recover on the next admitted generation in the original world, character and level. While connected, Lua echoes the exact payload and the bridge validates it before send. Server placement keeps the original spend key and stash UUID. Lua displays success once following the committed result.

If Node stops after the world commits retirement and before the bridge journal records the request, the next authenticated bridge session can recover it using `unsubmittedPlacement`. The private provider reads the existing custody row in the authoritative world SQLite file. It returns only the original request, lot and revision, and requires exactly one retired unspent candidate, a current tracked projection and the same independent custody check used at placement. The bridge journals that payload before publishing `stash-resume`. An existing local journal entry takes precedence, and the recovery is attempted when a new admitted generation starts. Placement still requires the normal accepted scene, geometry and separate worker checkpoint. No native release or save is repeated by this recovery. An ambiguous or unverified candidate stays fenced.

[src/receipt-journal.mjs](../src/receipt-journal.mjs) binds successful native **loot credits** to the original claimant and worker sequence. This placement consumes a previously owned lot and uses the existing stash custody and client request journals. A loot receipt on its own does not establish which native object resides in the actor's inventory.

## Reference decisions

- CoP `xrServer_process_event_ownership.cpp::Process_event_ownership` checks the owner and sender and reparents before broadcasting. `xrServer_process_event_reject.cpp::Process_event_reject` detaches the exact entity, and `InventoryBox.cpp::OnEvent` reflects native ownership in the client's open menu. Its match entity events lack durable delivery identity and a replayable spend. [Pinned references](references.md)
- xrRazom `xrr_patch_client.script::UICreateStash:OnAccept` sends peer placement to `xrr_rpc_pda.cpp::handle_peer_stash_deploy`, whose host Lua handler `OnPeerStashDeploy` creates the stock box and marker. Its client releases the bag after submitting the placement; its separate Quick Release waits for a new nearby anchor and transfers eligible items. `xrr_pda_stash.cpp::invalidate_stale_stash_anchors` cleans stale host anchors. ZoneM keeps the named dialog and worker creation, with a trusted pose policy and a durable exact-lot retirement before approval. [Pinned references](references.md)
- Monolith `CScriptGameObject::IterateInventory` exposes native membership and `CALifeSimulator__release` queues `GE_DESTROY` for online objects. The owning runtime observes the later disappearance of the exact object. Anomaly's stock backpack uses `EQ_BAKPK` and points its context action at `item_backpack.func_stash`. ZoneM's ordinary player delivery currently accepts food, attachments and ammo classes. The private adapter does not extend those rules or create a backpack to make the test pass. [Pinned references](references.md) · [Stock probe](stash-probe.md)

## Evidence and remaining live wiring

Run `node --test test/stash-placement.test.mjs test/stash-client-transport.test.mjs test/stash-custody.test.mjs test/stash-bridge.test.mjs test/stash-scene.test.mjs test/stash-world.test.mjs`. The suite exercises the extracted stock dialog callback and Lua mailbox rows, exact tracked delivery against SQLite, and simulated native retirement and worker saves. The recovery test closes and reopens the world SQLite connection with a durable retirement and an absent bridge journal. It checks that foreign scopes and unavailable custody receive no resume, then sends the original payload through `createStashScene`. An authenticated replay returns the same stash, with one retirement and one ledger spend. Additional cases cover a dispatch without retirement proof and two retired candidates in the same scope.

The existing disposable worker custody control exercises retirement on the worker's own actor. An ordinary player game needs a trusted private native custody transport and a validated owning-game checkpoint provider before it can use this path. The source integration points for that provider are:

1. In `client/gamedata/scripts/zonem.script`, route the approved managed `itm_backpack` delivery from `receive_loot` to the trusted materializer. The present `stock_class` and `grant_native` accept food, attachments and ammo. The new path needs the exact `EQ_BAKPK` section, one unit and zero ammo. Pass the delivery identity and exact spawned CSE to `driver.bind_delivery` before acknowledging it. The trusted coordinator registers that binding only after verified ownership and the ordinary delivery acknowledgement. Call `zonem_stash.install_mailbox` after the stock backpack hooks load and exchange its rows at the existing scene read/write boundaries. The disposable overlay demonstrates those Lua hooks.
2. Pass the private placement policy from `src/server.mjs` when constructing `world.liveInventory` for an enrolled character. In `src/persistence.mjs::liveInventory`, consult `placement.holds(lotId)` before exposing a managed lot from either restoration or pending loot delivery, including already queued rows on reconnect. Keep managed `itm_backpack` out of the aggregate `track` and `observe` consumption loop for those characters. That loop spends by section, so it could debit a different bag or consume the retired lot before `stashScene.dispatch`. Let the existing stash authority spend that exact lot alongside the placement journal. Continue to use the normal projection acknowledgement for bound items.
3. Supply `resolveCustody` and `unsubmittedPlacement` to the existing `startBridge` composition shown above, where the trusted private provider has access to the authoritative custody state. The bridge already invokes `session` for an admitted scope and sends the existing placement frame. A remote peer mailbox alone cannot provide the owner transport, checkpoint proof or recovery lookup.

The recovery evidence comes from focused tests with simulated worker and owning-runtime replies. The existing paired projection verifies an empty native stash through a separate fixture. [Worker control](custody-live.md) · [Projection follow-up](stash-pair-worker.md)

The [authenticated player placement adapter](stash-player-placement.md) adds the durable projection fence and paid request recovery after the original owning game goes away. Its focused test joins the source server over TCP and reopens the same SQLite world after disconnect.

Before follow-up work, recheck the pinned PvP, xrRazom and Monolith paths under [AGENTS.md](../AGENTS.md). Record the live evidence in the roadmap or linked notes. Keep stock sources, game files, private receipts and native saves out of Git, and preserve upstream notices when redistributing any reused source.
