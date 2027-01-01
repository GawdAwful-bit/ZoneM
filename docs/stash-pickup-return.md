# Disposable stock backpack return after cold restore

The trial starts from the successful `.local/pickup354` preflight and its original placement report. It cross-checks the reports and the one-unit backpack debit in a private copy of the original ledger, then copies the preflight worker's committed native and Marshal files. It reads the exact online `inv_backpack` through the existing pickup worker adapter before authorizing the stock return. The source worker, saves and ledger stay outside the trial's write paths.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/stash-pickup-return.mjs --live .local/pickup354 .local/source/Game .local/stash-return354
```

Replace `.local/source/Game` with the separate stopped Game matching the preflight worker's build. The output directory must be new. The trial records its result in `stash-pickup-return.json` and retains its private worker saves. Start a new output directory for each trial.

## What the trial checks

1. A fresh worker boots the copied checkpoint, and the normal readback proves the exact saved box is online and empty in both inventories. The return Lua rechecks the exact native ID and name, ALife tag and parent, the online box, actor reach, and both empty inventories immediately before dispatch.
2. The original placement used ZoneM's worker stash registry. The trial puts the paid `itm_backpack` section into the stock `player_created_stashes` entry for that exact box on the copy. It then calls the original `item_backpack.actor_on_item_take_from_box` handler with the verified empty box. This control exercises stock removal and backpack return from an already-empty box. There is no last-item Take in this fixture. Stock removal callbacks still run and can cancel the operation.
3. The stock handler owns native release and item creation. A later update must find the box absent from ALife and the live level, the stock marker cleared, all original backpacks unchanged and one new stock backpack parented to the actor in both native views. The trial saves twice and verifies the same returned native ID and name after a further clean shutdown and cold restore. The saved operation accepts an audit or returns the same receipt on replay without invoking stock return again.

The authorization file and native dispatch latch bind one isolated operation. An ambiguous or cancelled callback leaves the trial unresolved. The trial never writes an authoritative backpack credit, removes a live multiplayer stash or wires a new interaction. Production still needs the final Take and recipient proof, a durable server retirement fence and a one-time delivery to the authenticated recipient. [Pickup eligibility](stash-pickup.md) · [Online readback](stash-pickup-worker.md) · [Cold preflight](stash-pickup-preflight.md)

## Reference decisions and verification

- **CoP PvP `39c7348`.** `xrServer::Process_event_destroy` validates the owner, detaches children and broadcasts the destruction. `CInventoryBox::OnEvent` maintains the online membership from ownership events. The private trial waits for release and checks native ownership separately from command dispatch. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** The peer cancels the local `actor_on_stash_remove` and sends `xrr:stash_pickup`. `xrr_net_server.script::host_stash_pickup` requires the player-created marker and live emptiness, removes the marker, releases the box and returns one stock section to the sender. ZoneM's isolated native actor is the recipient for this trial. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CALifeSimulator__release` sends `GE_DESTROY` for an online entity. The ALife loader calls `PerformIDgen` for the saved IDs before loading the registry. The trial observes later absence and verifies the returned object's identity after the stock loader restores its paired save. [Pinned references](references.md)

```powershell
node --test --test-timeout=15000 --test-concurrency=1 test/stash-pickup-return.test.mjs test/stash-pickup-preflight.test.mjs test/stash-pickup-worker.test.mjs test/stash-pickup.test.mjs
```

The recorded `.local/pickup354` preflight matched the original placement report and the original debit in a read-only check. Both copied checkpoint pairs passed fingerprint verification. The focused tests exercise the Lua control with engine fixtures, the real mailbox transport, malformed evidence, cancellation, cold audit and replay. The January 1 trial verified both inventories, two post-return checkpoints, a cold load and replay. Only one original-section backpack remained in the actor inventory. Teardown then refused the test’s own 8,562-byte script because cleanup was capped at 8,192 bytes. Cleanup now bounds each read by the original file length and requires identical contents. The fresh repeat passed all checks including cleanup. The same backpack survived the second native boot, the retired box remained absent, and repeating the operation left the count at one. This proves stock return on the worker actor. The private test supplies the backpack section from the verified original debit. A connected recipient still needs a complete server delivery path. Keep save files and receipts outside Git and recheck the pinned references before follow-up. [Development workflow](../AGENTS.md)
