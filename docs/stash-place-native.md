# Native paired backpack placement control

This opt-in runner provisions two disposable Cordon games from a clean source. The owning game supplies the real authenticated test character's native actor and stock backpack. The other game receives the server's stock stash placement. Both games use the existing native save and marshal path. The runner uses a fresh loopback TCP server, an ephemeral account, the real SQLite world ledger and the durable stash bridge journal.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/stash-place-native.mjs 'E:\Path\To\Clean-Anomaly-Game' 'E:\ZoneM\.local\stash-place-native-trial01' --live
```

Use a clean, stopped Anomaly game source compatible with `dedicated/worker.mjs`, including stock game UI and compiled worker prerequisites. The run directory must be new and have an existing physical parent. The runner stages files only in its copied game directories. It stops both children and removes its overlays while preserving the run directory, database and checkpoints for inspection. Choose a new destination for each trial.

## Evidence collected by the live command

1. The private client joins with a fresh account. The server's admitted character and spawn must match the trusted owning game and SQLite world. A one-unit test lot travels through `liveInventory.next()` and the existing native custody materializer. After checking the bound ALife parent, online object, native name and actual inventory count, the private controller acknowledges that same lot through existing gear. It checks the persisted projection run before registering custody.
2. The owning game calls stock `item_backpack.func_stash` for the exact acknowledged object. It requires a real shown `UICreateStash` dialog for that ID before invoking its normal accept handler. The existing managed hook writes the native intent. The owning game provides exact retirement readback and two saved generations. The harness requires the bag's native inventory count to return to baseline before submitting a payload. A native receipt or count alone cannot authorize a spend.
3. The real server resolves reach and debits one unit from the exact authenticated lot while journaling the stable stash UUID. The separate level worker reports the empty native box and commits two save generations. Only then does the client see a placement response.
4. The runner withholds that response from the owning game, disconnects the account and restarts the level worker. The fresh admission resumes the original journal request. The server reads the same native stash UUID from the restored worker without a second release or creation. The owning game emits one acknowledged stock success, retains the baseline backpack count and shows no second debit. The report records both native reads, their stable UUID and the source and destination save stems.

The executable drives the stock dialog and accept handler from a private Lua test callback. It does not simulate pointer or keyboard input. A worker build that cannot open the stock dialog fails the run. Its private owning-game materializer consumes an exact authorized gear delivery in an isolated game. The ordinary launcher reward hook, its shared inventory fence and a remote player runtime remain separate integration points. [Authenticated placement adapter](stash-player-placement.md)

## Reference comparison and local verification

- **CoP PvP `39c7348`.** `xrServer_process_event_ownership.cpp::Process_event_ownership` checks sender and object parent. `xrServer_process_event_destroy.cpp::Process_event_destroy` validates the owning client, detaches the entity via `Process_event_reject`, and broadcasts destruction. `InventoryBox.cpp::OnEvent` applies the new parent on the client. This control retains exact native identity and owner checks, with a durable lot and request because a match's native handles do not define persisted ownership. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** Peer `xrr_patch_client.script::UICreateStash:OnAccept` sends a placement and releases its local bag. `xrr_rpc_pda.cpp::handle_peer_stash_deploy` invokes host `xrr_net_server.script::OnPeerStashDeploy` to create the stock entity. The private control uses the stock named dialog and separate native host, with a trusted owner proof and the server's accepted position before spend. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `alife_simulator_script.cpp::CALifeSimulator__release` sends the online destroy event. The existing custody driver independently checks actor, online and ALife views on later ticks. The owner and level worker save independently. [Native custody control](custody-live.md)

```powershell
node --test test/stash-place-native.test.mjs test/stash-player-placement.test.mjs test/custody-live.test.mjs test/stash-placement.test.mjs
```

The focused tests exercise opt-in directory scope, complete challenge-bound frames, the real managed Lua adapter with engine fixtures, the custody driver and the authenticated SQLite reconnect path. The test command starts no games. The first live trial observed the temporary fake_start actor. The driver now waits without consuming the challenge on that map. All ten focused checks and the corrected two-game Windows trial passed. The authenticated owner used Anomaly’s named dialog and retired the exact backpack once. A separate worker created one empty stock stash. Each game wrote two distinct checkpoints. A fresh admission found the same empty stash after cold restore and confirmed placement once. This checks the isolated adapter, not general live stash pickup. Keep native assets, saves, credentials and receipts outside Git. [Development workflow](../AGENTS.md)
