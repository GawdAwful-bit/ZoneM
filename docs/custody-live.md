# Trusted native backpack custody control

Run from the ZoneM checkout on Windows with Node 24 or newer, an idle ZoneM-compatible Anomaly 1.5.3 Game directory using pinned Monolith, and a new disposable worker destination. Substitute the source path for your compatible Game.

```powershell
node harness/custody-live.mjs "E:/ZoneM/.local/Anomaly" "E:/ZoneM/.local/custody-live-01" --live
```

The command provisions and starts a private Cordon worker with persistence enabled. It uses only the worker's own native actor and a separate SQLite world in the destination. No player process, network peer, existing inventory or player save participates. The source game is the copy source only.

## Pass conditions

1. Seed one test-only server lot of stock `itm_backpack` in the isolated database. Request it through `world.liveInventory.next()`. The private worker calls stock `alife_create_item` once, tags that exact returned CSE with the custody adapter, and waits for the matching native backpack in the worker actor's inventory. The server acknowledges the one existing delivery through `world.liveInventory.acknowledge()`, and the coordinator verifies that projection against the ledger.
2. Reserve the exact request and lot through `openStashCustody`. A guarded worker command runs the [custody adapter](../dedicated/zonem_stash_custody.script), which calls stock ALife release for that object. A later tick must confirm absence from ALife, online lookup and actor inventory. Two different validated worker checkpoints, with native save and marshal sidecar, must exist before the coordinator authorizes any spend. The control checks that the lot has not yet been consumed.
3. Place through the existing `openStashWorld` and `openStashWorker` path using the exact request, lot, revision and a server-selected Rookie Village anchor. Verify one native box, an empty verified contents list and a committed placement snapshot.
4. Stop the worker cleanly, reopen SQLite and start a new worker process on the saved world. Under a fresh process epoch, verify the original retirement record from marshal state and independently check that no matching backpack remains. Read back the same stash UUID and position. Replay the original request and verify one ledger spend, a single stash, no duplicate checkpoint from replay and no fresh backpack delivery.

The worker mailbox is private to the control. The scope flag, command nonce and complete `END` reply gate each request. Lua receives a retirement command only after the coordinator confirms its durable latch. Each new process gets a separate epoch. Only the original retirement operation can produce the restored absence result.

After either success or failure, the runner closes its channels and database, stops its own worker and removes matching staged scripts once the worker exits. The disposable root remains. Inspect `custody-live-report.json` for the native actor and bag IDs, the retired checkpoint evidence, the stash UUID and the restart result. If a prior run left that root behind, use a new destination for the next run. The worker retains only its usual native checkpoint generations. The report preserves the validated evidence observed at the time of retirement.

## Reference decisions

- **CoP PvP `39c7348`.** `xrServer_process_event_ownership.cpp::Process_event_ownership` checks sender and current parentage before migrating ownership and broadcasting. `xrServer_process_event_destroy.cpp::Process_event_destroy` checks the event's owner, detaches children using `Process_event_reject`, broadcasts and destroys the entity. The control keeps this existing-object and owner-first ordering. Its SQLite journal covers the separate persistent request and lot states absent from match-local parentage.
- **xrRazom `8fe4b7a`.** `xrr_patch_client.script::UICreateStash:OnAccept` sends deployment and releases the peer bag. `xrr_rpc_pda.cpp::handle_peer_stash_deploy` calls `xrr_net_server.script::OnPeerStashDeploy` to create the host box. `xrr_pda_stash.cpp::invalidate_stale_stash_anchors` prunes invalid native handles at join. This control tests both stock mutations in one trusted owning process, with checkpointed retirement before spend and a fresh-process audit.
- **Pinned Monolith `5bfd2f8`.** `CALifeSimulator__release` queues `GE_DESTROY` for an online ALife object. `CScriptGameObject::IterateInventory`, the CSE `parent_id` and the online lookup provide the readbacks the existing custody adapter uses. Stock `alife_create_item` returns the projected CSE for tagging, and the worker's `.scoc` saves the adapter's retirement record. This harness adds no engine or gameplay changes. [Pinned references](references.md)

## Verification and scope

```powershell
node --test test/custody-live.test.mjs test/stash-custody.test.mjs test/stash-world.test.mjs
```

The tests exercise generation-scoped mailbox parsing, the Lua driver and actual custody script under Lua 5.1 mocks, and the full orchestration with real SQLite and a simulated persistent worker. The live Windows control passed after correcting the disposable overlay option. One tracked worker backpack was acknowledged, retired from all three native views and spent exactly once. The stock container retained its identity on a cold reopen and a replay. A passing run establishes custody for the trusted worker actor only. It does not prove that a separate player's game or an untrusted report can establish retirement. Production placement and projected-client custody are unchanged.

Before follow-up work, repeat the CoP, xrRazom and Monolith comparison per [AGENTS.md](../AGENTS.md). Record the live result and remaining limits in roadmap-linked notes, keep game files and private journals outside Git, and retain applicable notices for any upstream material.
