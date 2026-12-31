# Stash custody and bridge transport

The optional client transport submits one backpack placement through the authenticated playtest scene. It matches the native dialog evidence to a trusted exact-lot custody result and waits for Lua to confirm that the armed payload matches. The wire request contains only `request`, `backpackId` and `revision`. The managed server independently checks custody and chooses the anchor. [Server contract](stash-world.md#attach-to-the-paired-server)

## Launcher and custody wiring

Stage `client/stash-bridge.mjs` beside the bridge module, and stage `client/gamedata/scripts/zonem_stash.script` with the matching ZoneM scripts when enabling this option. The ordinary bridge still starts without the optional module. For an explicitly enabled authenticated TLS playtest, import the optional module, open the private journal, and pass the adapter as the `stash` option to `startBridge`.

```js
const journal = openStashBridgeJournal(privateJournalPath);
const stash = createStashBridge({ journal, resolveCustody, onError });
const bridge = startBridge(mailbox, config, { stash, onEvent, onError });

// On launcher shutdown, stop mailbox polling before closing its journal.
bridge.stop();
journal.close();
```

The journal belongs in an owner-controlled directory outside the game mailbox. Keep it across reconnects and launcher restarts. It synchronously records the armed request before its first send and the committed placement before publishing completion to Lua. An acknowledged result leaves a record of its request and lot. Keep the journal and server state aligned when restoring a backup.

`resolveCustody(evidence, { signal })` must attest custody through the trusted runtime's independent native and ledger mapping. It can wait for that confirmation and returns either no result or the exact evidence fields plus the server-issued `backpackId`, nonnegative integer `revision`, `section: "itm_backpack"`, `count: 1` and `exclusive: true`. The evidence contains the world, character, level, generation, request, actor native ID, bag native ID and ALife name. Match all of them against the separately established binding. Record any native retirement or reservation in the trusted custody coordinator before it makes a side effect. Check its abort signal and native identity before applying a change. A mailbox intent alone is only an observation. The optional adapter never generates a lot, retires a native object, or translates an arbitrary backpack into a spend.

Install the stock dialog adapter before the first dialog, using the order in the [Lua adapter guide](stash-client.md#runtime-wiring). Connect its callbacks and result reader to the mailbox rows below. Keep the Lua managed mode active for the full managed game lifetime, including disconnection and travel. A new session row changes the generation. The Lua owner resets the old dialog context before processing an arm or resumption for the new generation.

## Mailbox rows

These are optional rows in the current `scene.txt` and `native.txt` frames. The existing native header carries the same generation as `stash-session`. Process a stash row only with that header and the current local level. Include at most one stash row in each native frame. Resend the current Lua payload on each fresh native update while pending. The bridge limits network placement attempts to one per 1.5 seconds and uses the same request ID on each attempt.

| Direction | Row | Lua action |
| --- | --- | --- |
| Bridge to game | `stash-session generation worldId characterId level` | Supply the generation, world and character to `session()`. Use the level to check current map. |
| Game to bridge | `stash-intent request actorNativeId bagNativeId nativeName` | Publish the evidence captured by `on_intent`. |
| Bridge to game | `stash-arm request actorNativeId bagNativeId nativeName backpackId revision` | Combine the row with session scope and call `ctl.arm` with `exclusive = true`. Lua must verify the old native object is absent. |
| Bridge to game | `stash-resume request backpackId revision` | Combine with scope and pass to `ctl.resume` with `exclusive = true`. Only the retained journal can supply this row. |
| Game to bridge | `stash-payload request backpackId revision` | Publish the exact return value of `ctl.payload()`. |
| Bridge to game | `stash-result request unconfirmed code` | Deliver `{type="stash-result", request=request, ok=false, code=code}` to `ctl.receive`. Keep custody and the request pending. |
| Bridge to game | `stash-result request placed worldId level containerId revision x y z` | Construct the successful result with its `container` and `position` tables and call `ctl.receive` with the current generation. Show the stock success message only when Lua accepts the result. |
| Game to bridge | `stash-ack request` | Acknowledge Lua's successful result delivery. Keep the acknowledgement available for later native frames until the published result clears. |

The bridge accepts a server result only for an armed request sent on the current admitted generation. It checks the result's world, level, stable container UUID and anchor, and forwards the sanitized result. The server records the stable request independently, so a reply lost after commit can be retrieved after reconnect. The bridge also retains a result that has reached its journal but has yet to be acknowledged by Lua. A failed response leaves custody pending. Recovery on a different world, character or level waits for the original scope.

## Reference decisions

- CoP PvP’s `Process_event_ownership` validates the sender and current parent before broadcasting an accepted ownership change. The client box applies the new parent and updates the open menu in `CInventoryBox::OnEvent`; `Process_event_reject` removes the parent-child link before sending the detach. These match entities do not provide a persistent backpack reservation or result receipt. ZoneM similarly presents an authoritative result after the state change. [Ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp), [InventoryBox](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/InventoryBox.cpp), [Detach](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_reject.cpp)
- xrRazom’s named `UICreateStash:OnAccept` sends `PEER_STASH_DEPLOY` with position and vertices, then releases the peer's backpack. `handle_peer_stash_deploy` calls host `OnPeerStashDeploy`, which creates the object and writes its map spot alongside marshal state. `invalidate_stale_stash_anchors` handles anchors left across reattachment. ZoneM keeps the dialog seam and host-owned box, while binding spend and replay to the authenticated lot and taking the position from the committed server result. [Peer hook](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_patch_client.script), [RPC](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_pda.cpp), [Host Lua](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_net_server.script), [Cleanup](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_pda_stash.cpp)
- Pinned Monolith’s `IterateInventory` exposes actual inventory membership and native `release` emits a destroy event for online objects. The Lua adapter reads back absence before arming because an online release can complete later. ZoneM’s normal gear delivery acknowledges a receipt without exposing the created native object identity. The current build therefore requires a separately trusted runtime binding for each candidate backpack. [Native inventory](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_inventory_owner.cpp), [Native release](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp), [ZoneM receipt application](../client/gamedata/scripts/zonem.script)

## Verification and limits

Run the [bridge regressions](../test/stash-bridge.test.mjs) with `node --test test/stash-bridge.test.mjs`. The TLS test uses the actual bridge, server, stash authority and SQLite ledgers. It exchanges native mailbox frames with a simulated game and uses a simulated worker. It disconnects after the paid server checkpoint and before the result, then opens a fresh bridge and journal connection. The original request resolves to one stable stash, with one worker create and two checkpoints. Local cases also test false custody, forged arm input, stale scope, retry pacing, duplicate results and acknowledgement recovery.

The launcher package and the Lua scene reader/writer still need wiring. A live paired run also needs an exact lot-to-native materialization binding and the trusted retirement step that establishes exclusive custody. Placement projection, container contents and native cleanup remain separate. No game was launched for these regressions.

Before follow-ups, recheck both multiplayer implementations and pinned Monolith using the [reference guide](references.md). Record targeted regression evidence and remaining limits in the roadmap or linked notes. Keep native assets, journal files, credentials and test installations out of git. Preserve upstream notices if reusing source or binaries.
