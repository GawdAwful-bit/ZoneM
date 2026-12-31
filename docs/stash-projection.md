# Empty stash visual projection

The disposable fixture draws the stock `inv_backpack` mesh at an empty stash's approved server anchor. The object with inventory remains on the native worker. The client uses the existing opt-in Monolith render-only constructor, which creates a level render attachment without a game object, ALife record, physics shell or collision form. There is no local inventory, pickup, release, PDA spot or saved object to reconcile. The fixture leaves a view blank if the checked binding, stock model, or session evidence is unavailable. [Render-only constructor](visual-only.md)

The unpacked stock `configs/items/items/items_anim.ltx` entry `[inv_backpack]` identifies `dynamics\devices\dev_rukzak\dev_rukzak.ogf`. The Lua adapter checks that exact stock section and mesh and uses the renderer's existing prefetch approach. It verifies the attachment flags, ownership and resulting transform. An overlapping local `inv_backpack` blocks the projection rather than masking an independent container. Stock unpatched Monolith and ordinary physics attachments are outside this test path.

## Call from the paired playtest

Before starting the two disposable games, call `stageDisposableStashProjection(game, { disposable: true })` for each game root. Keep each returned cleanup function and call it after that game exits. The staging function writes two loose Lua scripts without replacing files. Use the stock 1.5.3 layout and the experimental render-only Monolith binding on both clients.

After both launchers have authenticated, use a single checkpointed empty stash on the worker. Put both idle actors in clear first-person reach of its anchor. The native test requires an unobstructed line from each camera to the stock model center within 2.5 metres, with no open menu, local box or competing usable object there. The helper turns each actor for the test and restores the original facing.

```js
import { runPairedStashProjection } from './stash-projection.mjs';

const evidence = await runPairedStashProjection({
  disposable: true,
  stashId,
  signal: control.signal,
  peers: [
    {
      mailbox: a.dir,
      admission: {
        worldId: a.welcome.worldId,
        characterId: a.welcome.characterId,
        level: a.actor.level,
      },
      readApproved: (id) => stashes.read(alphaHandle, id),
    },
    {
      mailbox: b.dir,
      admission: {
        worldId: b.welcome.worldId,
        characterId: b.welcome.characterId,
        level: b.actor.level,
      },
      readApproved: (id) => stashes.read(bravoHandle, id),
    },
  ],
});
```

The client descriptors use identities from the trusted TLS welcomes. Each `readApproved(id, scope, { signal })` must use that peer's own live authority handle. The runner pins the ordinary launcher's current scene generation and checks both identities and the accepted level. It checks the optional `stash-session` row when present. A caller can supply the expected `admission.generation` explicitly. Both peer mailboxes need the existing disposable `test.flag`, client replica marker, and online scene. The default timeout is 16 seconds.

The result contains the stable stash ID, anchor and each client's `visible`, `use`, `withdrawn` and `missingMesh` receipts. The runner refreshes each short-lived approval while the Use checks are active. Lua verifies the camera aim and native target independently before pressing the bound Use key. It checks the native callback, holds the key across actor updates, checks inventory membership and relevant stock callbacks, and checks for a menu or native ALife object. Both clients then acknowledge an empty projection. The final pass sends the same approved view with a test-only missing mesh alias. The fixture asks the real engine filesystem about that alias through the same prefetch gate and requires an empty `mesh-unavailable` report. This check does not remove or change the stock mesh.

The runner removes its flags, active views and interaction requests on success, failure or cancellation. The two per-run reports and Use receipts remain available for evidence. Call the staged-script cleanup only after the corresponding game exits. The runner creates no native worker or game process.

## Manual disposable run

1. Stage separate disposable Alpha and Bravo games with `stageDisposableStashProjection(game, { disposable: true })`. Keep its cleanup function until the game exits.
2. Use the private stash playtest, with a persistent native worker and trusted custody. With the low-level manual publisher, both client harnesses need valid TLS admissions, their own `test.flag`, `replica.txt` and a current `stash-session` row from the optional bridge. Create the empty stash through Alpha. Obtain its stable UUID from the committed placement. For each client use the server harness's authenticated handle to call `openStashWorld.read(handle, id)` independently. The existing TCP placement result lacks the read and emptiness proof. [Worker and read authority](stash-world.md) · [Bridge session](stash-bridge.md)
3. Open one publisher per disposable mailbox. Pass the current authenticated generation, world ID, character ID and level. Bind each trusted read to that peer's actual authority handle and stop publishing if the admission changes. Refresh the approved view about once per second while needed. Each published view expires at most three seconds after its read starts. A failing or nonempty approval withdraws the previous view.

```js
const view = openStashProjectionMailbox(mailbox, {
  disposable: true,
  readApproved: (id, scope) => readForCurrentAdmittedPeer(id, scope),
});

await view.publish({ generation, worldId, characterId, level }, [stashId]);
const sample = view.report();
```

`readForCurrentAdmittedPeer` is the trusted fixture integration point. It checks the requested scope against the current peer session and calls `openStashWorld.read` for that specific handle. Use the returned server container reference, position, checkpoint and verified contents. Neither the Lua mailbox nor the writer derives coordinates from a dialog or a player report. The helper carries stable identity and anchor only. It excludes the worker's native ID, checkpoint name and inventory rows.

4. Check that the reports for Alpha and Bravo show the same UUID, revision and transform and that both see the stock backpack at the server's anchor. From each game, aim directly at the visual, try the stock Use and pickup actions, and move through it. Expect no inventory prompt for the visual, no item ownership event, no native box at that anchor and no collision. Compare the worker and SQLite records before and after the attempts. Exercise ordinary save restrictions and an actor reload or zone transition in the disposable run. The projection should clear and return only after a fresh scoped approval, with the same authoritative stash after worker recovery.
5. Publish an empty list to verify withdrawal while still connected, then republish the original UUID. Stop refreshes to verify expiry. Disconnect Bravo and confirm Alpha's approved view can continue. A stale approval or report from the previous generation must not restore Bravo's visual. Have Bravo reconnect and read the same UUID again. Read `view.report()` for the sequence, status and actual transforms. `blocked` means the native safety or asset checks prevented the view. `clear` means live approval is absent or expired. Close both publishers, verify their visuals disappear, then run the staged-script cleanup after the games exit. The reports remain available for inspection.

## Reference decisions

- CoP PvP's `Process_event_ownership` changes the server entity parent before broadcasting. `CInventoryBox::OnEvent` updates the native inventory and menu for that real entity. `Process_event_destroy` checks the owner and recursively destroys its children. A client-owned inventory box would therefore introduce an independent gameplay path. This fixture leaves the item and container lifecycle with the worker. [Server ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp) · [Inventory box](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/InventoryBox.cpp) · [Destroy](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_destroy.cpp)
- xrRazom's `apply_add` waits for the host object matching the expected section before adding a peer stash spot. `xrr_on_object_use` requests contents from the host on box interaction. `invalidate_stale_stash_anchors` prunes unmatched anchors and `host_peer_emptied_stash` owns native retirement and advertises removal. ZoneM uses the same separation of host identity from peer presentation. Its clients lack xrRazom's shared native object registry, so the fixture uses a level render attachment and removes it when approval or the admitted scope changes. [Stash anchors and retirement](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_pda_stash.cpp) · [Container use](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_container_sync.cpp)
- Pinned Monolith's `AddAttachment` creates an ordinary script attachment and `CLevel` owns the attachment registry. The ordinary attachment initializes a collision form. Its level-owned registry is destroyed at level shutdown. The existing ZoneM patch adds the distinct render-only constructor and blocks the native collision and game-object parenting paths. Using that constructor avoids attempting to simulate a lock with an ordinary stock box or a frozen physics proxy. [Lua binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp) · [Attachment registry](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level.cpp) · [Collision implementation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp) · [Existing patch](../native/visual-only.patch)
- CoP PvP and pinned Monolith route the Use action through `CActor::ActorUse`, which only opens a native inventory box after the actor has acquired an inventory-box target. Monolith pickup additionally requires a usable native inventory item. xrRazom intercepts the box menu path in `CUIGameSP::StartCarBody` to request contents from the host. The fixture therefore invokes the bound native Use path and checks input receipt, ray, target, inventory and menu evidence together. Calling a native object's `use` method directly would bypass the target acquisition being tested. [CoP actor Use](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorInput.cpp) · [Monolith actor Use](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ActorInput.cpp) · [Monolith pickup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor_Feel.cpp) · [xrRazom stock menu](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/UIGameSP.cpp)

## Evidence and limits

```powershell
node --test test/stash-projection.test.mjs test/stash-world.test.mjs test/stash-client-transport.test.mjs
```

The 15 focused tests passed. The projection test opens the real stash authority in a disposable SQLite database and reads one committed empty native stash for both authenticated fixture handles. A separate paired runner test uses the ordinary launcher scene and mocked Lua engine to verify Use press and release, unchanged inventory, visual withdrawal, and the missing-mesh phase. The error test injects a native inventory callback and verifies that the runner fails and cleans up both peers. The remaining projection regressions cover idempotent refresh, expiry, stale scope, nonempty or uncommitted records, unsafe flags and local box overlap.

A paired Windows run used the 358232f visual client artifact with its own verified executable pin in two local test packages. Both clients saw one approved stock backpack mesh at the same anchor. Each sent one Use press, held for 301 ms and 317 ms, with unchanged four-item inventories. Both removed the visual on withdrawal and reported no visual under simulated mesh loss. The full paired run passed 72 additional checks and both games exited cleanly. Package activation, stock menu access and content transfer remain separate.

Run `node harness/playtest.mjs --native --background --stash-pair --worker CLEAN_GAME --server SERVER_PACKAGE --alpha VISUAL_A --bravo VISUAL_B`. The runner provisions a fresh persistent native worker, stages the two test scripts per game, opens the [isolated custody fixture](stash-pair-worker.md), and retains receipts in the report directory. This requires experimental clients. Normal released clients are still pinned to the stock engine.

Before a follow-up, recheck the two multiplayer implementations and pinned Monolith using the [reference guide](references.md). Record the targeted regression and live evidence in the roadmap or linked notes. Keep stock game assets, checkpoints, test installations and credentials out of git. Retain applicable upstream notices if reused code or binaries are distributed.
