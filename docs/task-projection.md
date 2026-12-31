# Fanatic tutorial PDA projection probe

This opt-in sidecar shows the first observed Fanatic training objective as a temporary stock secondary-task map spot. Hovering the spot in the PDA shows the stock localized objective title with a ZoneM prefix. The stock spot definition also supplies a minimap icon. Fanatic's real task list, active selection, dialogue state, and rewards stay under the local task manager.

## Integration

1. Stage `stageTaskProjection(game, { disposable: true })` in the source and receiving game before launch. The source is a trusted disposable worker or client with an existing native Fanatic task. The receiver is a separate disposable ZoneM replica connected in Cordon. Both harness mailboxes need `test.flag`. Keep the source alive after observing acceptance so it can continue supplying fresh observations.
2. Open the observer on the trusted source mailbox and the projection on the receiving mailbox. In paired test code call `publish()` at roughly 250 ms intervals. The reader must come from the trusted source under harness control. The private files convey a test observation rather than a user-submitted task action.

```js
import { openTaskProjectionClient, openTaskProjectionObserver, stageTaskProjection }
  from './task-projection.mjs';

stageTaskProjection(sourceGame, { disposable: true });
stageTaskProjection(replicaGame, { disposable: true });

// After both disposable games have started and the replica is online:
const observed = openTaskProjectionObserver(sourceMailbox, { disposable: true });
const projected = openTaskProjectionClient(replicaMailbox, {
  disposable: true,
  readObserved: observed.read,
});
```

3. When `projected.status()?.state` is `visible`, inspect the normal PDA map with the secondary-task filter enabled. This acknowledgement means the stock map manager reads back the owned marker. HUD and PDA rendering still depend on native visibility and filters. The receiver should have no Fanatic entry in its task list. Pause publication to verify expiry, or disconnect to verify withdrawal. Close both handles to disable the sidecars. `close()` leaves the diagnostic files in the disposable mailbox.

The Lua hooks are `zonem_task_projection.read_stock()`, `zonem_task_projection.apply(snapshot)`, and `zonem_task_projection.clear()`. The stock read requires both the native in-progress task and the Lua selected stage 0 entry. It also checks the actual native title key and target object, because stage 0 spans later tutorial objectives. Only `task_fanat_training_1_1` at the boar training restrictor is eligible. A changed objective or terminal state yields an inactive observation. [Existing native progression probe](progression.md), [sidecar](../harness/task-projection.script), [mailbox API](../harness/task-projection.mjs).

The receiver resolves the anchor by story ID in its own ALife world. It checks both directions of the story index, the restrictor section and the pinned vertices. The stock `all.spawn` contains one matching `space_restrictor` with `[story_object] story_id = esc_2_14_boars_kmb_restr`. Its level vertex `260611` maps through the stock Cordon cross table to game vertex `630`. The relay never passes a source engine object ID as a destination target. A missing anchor, an existing local task or an occupied map spot leaves the projection unavailable. [Stock cross-table loader](../src/portals.mjs#L382), [replica ALife gating](../client/gamedata/scripts/zonem.script#L368).

Repeated or older revisions cannot extend the marker lease. The observer stops supplying old records after one second, and a receiver drops its marker after 2.25 seconds without a newer active observation. An explicit inactive revision clears immediately. The receiver also clears on actor teardown, load, same-process clock rollback, link loss, or replacement bridge UUID. Reconnect needs a new projection handle and nonce. Only the owned spot is eligible for removal. If a competing marker takes the first matching slot, the probe reports cleanup pending and keeps the foreign marker intact while it retries. The temporary marker is omitted from saves.

## Why the map spot is the safe surface

- Stock `task_objects.CGeneralTask:give_task()` evaluates `on_init`, sets complete and fail functors, and calls the native task API. For this task, `tm_escape.ltx` spawns the training boar squad at initialization and can grant a random item on completion. The PDA task list enumerates native `CGameTask` objects. A task-list row would require registering an actual gameplay task or changing the UI. The sidecar instead calls the native nonserializing `map_add_object_spot`, supplies a localized hover hint, and leaves its pointer disabled. Monolith distinguishes raw spots from the `CMapLocation` pointer owned by each native task. The implementation checks the spot before removing it. [Monolith task registration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/GametaskManager.cpp#L93), [native task marker ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/GameTask.cpp#L68-L120), [PDA hover hint](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/map_hint.cpp#L87-L96), [native map binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L443-L471).
- Original CoP PvP applies artefact-hunt rewards in a server objective event and distributes match state separately. Its PDA task list also consumes registered native game tasks, while the level script exposes a separate generic map location function. This probe uses the display path and leaves the objective transition with the stock source. [CoP objective event](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_artefacthunt.cpp#L648), [CoP native task list](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ui/UISecondTaskWnd.cpp#L132-L154), [CoP map binding](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_script.cpp#L255-L273).
- xrRazom's `OnJoinTask` and `OnPlayerTask` store host stage, text and target evidence, resolve task shadows, and call `apply_remote_task` when a native row is missing. Its peer task patch suppresses `on_init` and supplies separate reward and outcome handling. The projection retains the explicit observed title and target, resolves the existing local restrictor, and keeps task creation and gameplay transitions outside the client view. [xrRazom join handler](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_net_client.script#L457-L490), [xrRazom peer task patch](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_patch_quests.script#L1118-L1129).

Run `node --test test/task-projection.test.mjs` with `TEMP` and `TMP` set to the task's E: temp directory. The tests cover the stock read contract, scope fencing, expiry, disconnect, local-task conflicts and matched-marker removal with Lua mocks. The stock spawn identity was checked offline. A disposable DX11 run is still needed to confirm that the receiving client's restrictor registers at runtime and the marker and hover label draw as expected.

## Authenticated scene test

[Training view adapter](../harness/training-view.mjs) wraps the confirmed server ledger and a trusted native observer. A live Cordon scene includes the current objective only when the authenticated character owns that training record. The adapter accepts the exact original objective and excludes native object IDs. The receiver is bound to one disposable mailbox and the current bridge epoch. The scene can explicitly clear a marker. Missing updates let its lease expire.

The [TCP test](../test/training.test.mjs) passed with two logins, the real server and a simulated native observation. It checked an untrusted client attempting to set the objective, a repeated sequence, an unsupported target, removal and a disconnected client. The HUD and PDA still need a native visual check. The marker does not change quest state or execute actions.
