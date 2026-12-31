# Authenticated stock stash discovery and reads

An admitted player can now discover a nearby checkpointed stash and ask the same private server to read its stock `inv_backpack`. The read uses the current worker's verified native object and the container's SQLite revision. Both players use their own accepted poses and visit-scoped handles. The operation uses the existing stash created by the worker, with no local container creation.

## Server and launcher wiring

Enable the existing `stashPlacement` option on a private persistent playtest with an account allowlist. Use `openStashWorld` or `openStashPlacement(...).openAuthority` as before. Both supply `nearby` and `read`. A placement-only authority can omit either method. The lookups use the same `reachable(live, target, 'list')` geometry policy. `src/server.mjs` already forwards authenticated scene `stash` fields and returns the asynchronous `stash-result` frame.

The launcher can wrap its existing placement adapter at the point where it calls `startBridge`.

```js
import { withStashViews } from '../client/stash-view.mjs';

const stash = withStashViews(linked.stash);
const bridge = startBridge(mailbox, config, { stash, onEvent, onError });
```

`stash.nearby()` starts discovery. `stash.open(containerId)` starts a read of one selected stash. Each returns a request ID if queued. Match `onEvent` to that request ID and the current generation. The wrapper sends on the next accepted native scene, yields the scene's `stash` field to placement, and stops retrying after ten seconds. It discards pending reads on a new admission. Provision the wrapper with the other stash modules if packaging this private composition.

## Wire frames

| Request under `scene.stash` | Successful `stash-result` fields |
| --- | --- |
| `{ action: 'nearby', request }` | `action`, `request`, `ok: true`, `stashes` |
| `{ action: 'view', request, containerId }` | `action`, `request`, `ok: true`, `container`, `position`, `items` |

Discovery returns up to eight previously checkpointed anchors on the active level within 3 m and server geometry reach. Its result carries `{ container, position }` per candidate. It is a catalogue lookup with no current worker observation for those anchors. Open the specific target before treating its view as current. The worker can report that a committed stash is absent or unresolved.

Opening requires the server's registry row, the active worker's `inspect`, reach revalidation after inspection, and exact agreement between native items and the ledger. `items` contains `id`, `section`, `count`, `ammo`, `condition` and `revision`. The client receives no native IDs, checkpoint stems, graph vertices or prior owner. Responses over the scene packet budget are withheld as `STASH_VIEW_TOO_LARGE`. Unknown, unreachable and unverified stashes report `STASH_VIEW_UNAVAILABLE`. A disconnected, downed, or departed admission receives no pending snapshot. These reads never spend, deposit or withdraw a lot.

## Stock Use integration boundary

The existing [paired projection](stash-projection.md) draws a render-only `inv_backpack` and verifies a real press of the bound Use key. A render attachment has no `CInventoryBox` target or native ownership list. The caller should associate an eligible projected anchor with its verified stock Use intent and call `stash.open` for that stable UUID. Enable the stock menu only when a safe game-side target or stock row adapter can show the approved snapshot. The world and bridge work here supplies the snapshot. The current game hook still needs to consume it, withdraw the menu on stale scope or reach, and prevent local take or put from acting as an ownership change.

## Reference decisions and evidence

- **CoP PvP `39c7348`.** `xrGame/ActorInput.cpp::CActor::ActorUse` starts the existing inventory search for the engine's selected box. `xrGame/InventoryBox.cpp::CInventoryBox::OnEvent` maintains native children and updates the active menu from replicated `GE_OWNERSHIP_TAKE` and `GE_OWNERSHIP_REJECT`. ZoneM keeps the worker's real box and verifies its children at open time. Its separate client games need a stable container ID and an admitted read because they lack CoP's shared match entities. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `src/xrGame/xrRazom/sync/xrr_container_sync.cpp::xrr_on_object_use` maps Use on an existing box to a peer request. `net/xrr_rpc_npc_trade.cpp::handle_container_open` calls the host Lua open path and queues the native box snapshot after pending creation. `xrr_net_server.script::xrr_host_dispatch_box_open` runs the stock callbacks in the host process. ZoneM reuses the per-use host snapshot boundary for player-created stashes and checks server reach plus SQLite item identity before replying. The existing worker `inspect` path reads the persistent box. It invokes no new loot generation. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `src/xrGame/ActorInput.cpp::CActor::ActorUse` calls `CUIGameSP::StartCarBody` for a usable native box. `script_game_object_inventory_owner.cpp::CScriptGameObject::IterateInventoryBox` enumerates its actual children. `InventoryBox.cpp::OnEvent` couples item movement to native ownership events. This explains why a renderer attachment can prove visual reach without opening the stock menu. [Pinned references](references.md)

```powershell
node --test test/stash-view.test.mjs test/stash-scene.test.mjs test/stash-world.test.mjs test/stash-placement.test.mjs test/stash-client-transport.test.mjs test/stash-projection.test.mjs
```

The focused tests use the actual scene and SQLite authority with simulated worker replies. They exercise the second player's discovery and open, stock row verification, geometry and travel denial, restart-safe existing placement compatibility, stale client replies and unchanged inventory apart from the original placement spend. Earlier [native placement](stash-world.md) and [paired visual](stash-projection.md) runs verified those separate components. This change has no new native menu or game-process evidence. Recheck the pinned references and add targeted paired evidence when connecting native Use and the stock menu. [ZoneM workflow](../AGENTS.md)
