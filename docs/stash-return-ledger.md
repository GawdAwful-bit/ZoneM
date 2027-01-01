# Private ledger proof for a returned stock backpack

The native return trial in `.local/return378` proves that one `itm_backpack` entered the worker actor's inventory and survived a cold restore. Its completed report, authorization and retained worker reply agree on the operation, retired box and returned native ID. The native receipts do not record condition. The ledger trial requires a new cold inspection rather than filling in that field.

## Commands

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/stash-return-ledger.mjs --verify .local/return378
node harness/stash-return-ledger.mjs --live .local/return378 .local/source/Game .local/stash-return-ledger378
```

The first command checks the retained reports and native and Marshal fingerprints without launching a game or creating a ledger lot. For the second command, replace `.local/source/Game` with the separate stopped Game that matches the return worker's executable. The destination must be new. The trial records results in `stash-return-ledger.json` and uses a fresh worker and a private copy of the original SQLite world. The original placement, preflight and return directories remain read-only.

## What the ledger trial proves

1. The fresh worker loads the committed return generation. A read-only Lua audit matches the saved operation and proves that the retired box and its children remain absent. It rechecks the returned native backpack and the original inventory baseline, requires the original actor to own it online and in ALife, and records its actual condition from both objects. The audit makes no item or world changes.
2. A single SQLite transaction checks the original one-unit placement debit, then records the private retirement receipt and grants one existing stock inventory lot. The grant uses the measured condition. The returned lot ID comes from the stable return operation. The original spent backpack and placement records remain in the copied ledger. A competing receipt for the same retired box or debit fails, and an identical retry returns the same lot.
3. Local TCP test peers use the ordinary gear offer and acknowledgement flow. The placement account is resolved from the copied ledger. A different account cannot acknowledge its lot. The intended account disconnects with the offer pending, the server restarts, and the same audited game run receives that same lot once. After acknowledgement, another server restart produces no repeat offer. The final `projected_items` row points to the authenticated character and the audited native run. The test acknowledges the physical object already observed in the worker inventory, so it has no native materializer that could create a second backpack.

This control uses the trusted worker actor from an empty-placement experiment. It does not exercise a multiplayer final Take, client-side backpack materialization or cross-process ownership of an ordinary player actor. The private receipt provides a retirement record for this proof. Production discovery, pickup dispatch and one-time delivery still need an authenticated integration. [Stock native return](stash-pickup-return.md) · [Server eligibility boundary](stash-pickup.md)

## References and verification

- **CoP PvP `39c7348`.** `xrServer::Process_event_ownership` checks sender and current parent before updating ownership and broadcasting. `CInventoryBox::OnEvent` applies the native inventory change. Its match-local entity IDs do not distinguish a durable ledger grant from a reconnect. ZoneM records one stock lot and binds acknowledgement to a current game run. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `xrr_net_server.script::host_stash_pickup` releases the verified empty player stash and calls `SendGiftSection` for its sender. `xrr_net_script.cpp::lua_players_send_gift_section` passes section and condition to the host item intent. The private ZoneM trial reuses the observed stock return but takes condition from the actual native object and records the credit before the authenticated gear exchange. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CALifeStorageManager` restores original IDs with `PerformIDgen` before loading the registry. A reappearing numeric ID is insufficient by itself. The new audit also checks the saved return operation, native name, section, ALife parent and online membership. [Pinned references](references.md)

```powershell
node --test --test-timeout=14000 --test-concurrency=1 test/stash-return-ledger.test.mjs test/stash-pickup-return.test.mjs test/stash-pickup.test.mjs test/stash-claim-delivery.test.mjs
```

The focused tests run the Lua audit with engine fixtures and use real SQLite and loopback TCP for the grant, rollback, conflicting replay, reconnect, restart and acknowledgement checks. The saved `.local/return378` evidence is independently verifiable without starting a game. The combined trial passed on Windows. A fresh native process verified the absence of the emptied box and exactly one `itm_backpack` at condition 1. The private server kept the same single lot after disconnect and restart before acknowledgement. After acknowledgement and another restart, no second delivery appeared. This trial validates the audit and ledger with a stopped checkpoint. Live client placement and return in a shared session remain separate. Keep private saves and receipts outside Git and recheck the pinned references before follow-up. [Development workflow](../AGENTS.md)
