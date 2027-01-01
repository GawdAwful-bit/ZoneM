# Read the exact empty stash on its native worker

The private worker probe reads the existing ready stash record and its name-checked ALife tag. It requires the same numeric ID, name, `inv_backpack` section, inventory-box class and top-level ownership on the online object. The ALife vertex must belong to the admitted map. Both positions must agree with the approved anchor within 0.5 m and with each other within 0.25 m.

One actor update checks the stock `is_inv_box_empty()` result, iterates the online inventory, and scans the ALife registry for any entity with that box as parent. An offline box, an untagged child, an online child or an unresolved identity withholds proof. The Lua adapter reads the existing state and writes only its own response mailbox. It never dispatches native commands that change the box.

## Attach to a disposable worker

Stage [the existing stash host](stash-world.md) and this probe on the stopped private worker before its first launch. Start that worker through the existing persistent bootstrap. Use the same worker instance for its ordinary stash authority and its new pickup channel. Both reads stay on the authoritative host for the map.

```js
import { createStashPickupRead, openStashPickupWorker, stageStashPickupWorker } from './harness/stash-pickup-worker.mjs';

const unstagePickup = stageStashPickupWorker(workerGame, { disposable: true });
const host = await startWorker(workerGame, { level, persist: true });
const channel = openStashPickupWorker(host, { disposable: true, worldId, level });
const readApproved = createStashPickupRead({
  worldId, liveSession, readApproved: stashes.read,
  workerFor: map => map === level ? channel : undefined,
});
const pickup = openStashPickupValidation(db, { enabled: true, worldId, liveSession, readApproved, reachable });
```

`createStashPickupRead` keeps the normal authenticated, checkpointed ledger view and adds `liveBox: { nativeId, section: 'inv_backpack', empty: true }` only after the second read proves both native views. It checks the admission and selected channel across the async calls. The [server gate](stash-pickup.md) then rechecks the durable stash, final Take and recipient acknowledgement. This result is evidence for pickup eligibility. Box retirement and backpack return still need a separate durable operation.

The channel binds each request to the worker's boot epoch, a private lease and one nonce. It permits one outstanding read, checks the worker identity before accepting the response and ignores incomplete or older responses. Lua waits for the owning actor's first update and withholds readback after that actor reloads or is destroyed in the same process. A fresh process gets a new channel. Close the channel before worker shutdown and run the staging cleanup after the process exits. The last response remains in the private mailbox for evidence.

Under the stock online bubble, an offscreen or offline stash may still satisfy the ordinary ALife-only contents read. Pickup waits for an online witness from the owning worker. The adapter does not take over streaming or move a worker actor to force the box online.

## References and focused evidence

- **CoP PvP `39c7348`.** `xrServer_process_event_ownership.cpp::Process_event_ownership` validates the sender and object parent. `xrServer_process_event_reject.cpp::Process_event_reject` verifies the original attachment, while `InventoryBox.cpp::OnEvent` updates the online box list on take and reject. Separate ZoneM registries make an ALife parent scan and a live box read necessary. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_patch_client.script` cancels `actor_on_stash_remove` and sends `xrr:stash_pickup`. `xrr_net_server.script::host_stash_pickup` requires a player-created stash and refuses an offline or nonempty host box. The ZoneM probe preserves that online requirement and also checks its own stable ALife tag. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CScriptGameObject::IsInvBoxEmpty` delegates to `CInventoryBox::IsEmpty`. `IterateInventoryBox` resolves only online children found in the object registry. `CALifeSimulator__iterate_objects` traverses the ALife registry separately. The probe requires both views because the online iterator can omit unresolved entries and ALife can hold an offline child. [Pinned references](references.md)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test --test-timeout=12000 --test-concurrency=1 test/stash-pickup-worker.test.mjs test/stash-pickup.test.mjs test/stash-world.test.mjs test/stash-claim-worker.test.mjs
```

The tests run the Lua file with engine fixtures and exchange a complete reply through the actual Node mailbox transport. They cover boot and lease mismatch, repeated requests, actor reload, the wrong ID or name, foreign tags, differing positions, offline state, either inventory being nonempty, and a changed worker or session. No game was launched. Native confirmation requires an existing checkpointed player stash whose owning worker actually keeps the emptied object online. Recheck pinned references before that run and keep native saves and receipts outside Git. [Development workflow](../AGENTS.md)
