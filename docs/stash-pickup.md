# Validate stock backpack pickup after the last Take

In stock Anomaly, taking the last item from a deployed `inv_backpack` triggers `actor_on_stash_remove`. If the callback permits removal, the stock script releases the box and returns its recorded backpack section to the actor who emptied it. A placed box that has never held an item does not trigger that path. Moving the stash to another anchor would require a separate stock placement after retrieving the backpack.

`openStashPickupValidation` checks this boundary on the authoritative SQLite world. It verifies the original checkpointed placement and its exact one-unit backpack debit. It then matches the current container revision to the final committed Take made by the authenticated actor, including that actor's latest acknowledged delivery of the exact last item. An in-flight claim, remaining contents, a stale game run, or a changed container revision blocks eligibility. The actor must still be in reach after the worker inspection.

The existing worker inspection validates the tagged ALife box and its children. Pickup additionally needs an online read of the same `inv_backpack` with `is_inv_box_empty()` true. An offline or otherwise unverified box fails the check. The module rechecks the ledger after the async inspection so a deposit or a superseded gear acknowledgement cannot make an older empty report eligible.

## Private integration contract

```js
const pickup = openStashPickupValidation(worldDb, {
  enabled: true, worldId, liveSession, readApproved, reachable,
});
const evidence = await pickup.verify(handle, {
  takeRequest, containerId, containerRevision,
});
```

- Initialize the existing placement, container and withdrawal authorities first. `liveSession(handle)` must resolve the authenticated character, current game `run` and accepted pose. Use the same account, downed-player, transfer and socket rules as Take. `reachable(live, position, 'pickup')` applies the server's geometry policy.
- `takeRequest` and `containerRevision` refer to the successful last-item Take receipt. The verifier obtains the source backpack, stock section, revision, coordinates and native box ID from existing authority records.
- Extend the trusted worker inspection to return the existing approved view plus `liveBox: { nativeId, section, empty }` from the online stock object in the same worker read. It must confirm the same rendered and ALife identity, exact section and both inventories, with normal worker epoch and reach checks. The existing ALife-only inspection deliberately cannot supply this evidence by itself.

The module reads eligibility and issues no durable removal reservation. The remaining integration needs a trusted worker retirement operation, a durable fence against competing reads and transfers, later live and ALife absence checks with a native checkpoint, and an atomic one-time rule for returning the backpack and withdrawing the UUID from discovery. The owning game still needs the stock interaction linked to that receipt. The current projection and client controls have no new pickup or movement path.

## Reference decisions and verification

- **CoP PvP `39c7348`.** `xrServer_process_event_ownership.cpp::Process_event_ownership` checks the sender and parent before broadcasting a transfer. `xrServer_process_event_destroy.cpp::Process_event_destroy` verifies ownership, detaches and broadcasts destruction. The client applies native parent changes in `InventoryBox.cpp::OnEvent`. Those match-local events have no persistent placement, debit or delivery receipt. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_patch_client.script` cancels the local `actor_on_stash_remove` and sends `xrr:stash_pickup`. `xrr_net_server.script::host_stash_pickup` checks the sender, player-created registry and live online emptiness before releasing the box and returning one stock item. The ZoneM validator additionally checks its own placement journal, final Take and current delivery acknowledgement because the games have separate registries. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CScriptGameObject::IterateInventoryBox` reads the online engine object's children, while `CALifeSimulator__release` can queue destruction for an online object. An empty ALife record alone does not certify the online box, and dispatch alone does not certify retirement. ZoneM requires the live evidence for eligibility and leaves retirement proof to its own future checkpointed operation. [Pinned references](references.md)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test --test-timeout=12000 --test-concurrency=1 test/stash-pickup.test.mjs test/stash-claim.test.mjs test/stash-claim-delivery.test.mjs test/stash-world.test.mjs test/stash-network.test.mjs
```

The focused pickup tests use real SQLite placement, claim and delivery transactions with simulated native and online worker observations. They cover the original spend, exact recipient, stale run, pending claim, ledger and online emptiness, missing live proof, a different native ID, reach and session changes, and a deposit racing inspection. The positive case changes no container, item or consumption row. No game was launched. Recheck the pinned references before native integration. [Development workflow](../AGENTS.md)
