# Stock consumable across a paired reconnect

The harness uses bread as a representative item. The development server and bridge exchange independent one-use tokens for [14 stock sections](food-sections.md). Use matching server and client builds. A token is issued only after the stock count matches the server ledger. Other sections retain their ordinary Anomaly path. The paired bread result below is recorded separately from the all-food run.

Run from the ZoneM checkout on Windows with Node 24 or newer and two matching, idle, disposable playtest launcher installations. Use a new report directory outside both launchers. Each launcher must start without a `Game/appdata/zonem` directory.

```powershell
node harness/consume-live.mjs --alpha "E:/ZoneM/.local/DisposableAlpha" --bravo "E:/ZoneM/.local/DisposableBravo" --root "E:/ZoneM/.local/consume-live-01" --live
```

The runner uses the existing launcher backend and native bridge for both processes and a private TLS playtest server on loopback. No separate dedicated installation or native population worker is needed. Both games start in Cordon. Leave their controls idle until the run completes. This scenario is separate from the existing medkit-dose and transfer-crash coverage. [Native medkit doses](medical.md) · [Transfer recovery](transfer-recovery.md)

## Online stock use

Use launchers staged with the matching bread-use client script and bridge in both the installed game and launcher payload. Run from the checkout containing the corresponding server scene handler.

```powershell
node harness/consume-live.mjs --alpha "E:/ZoneM/.local/DisposableAlphaOnline" --bravo "E:/ZoneM/.local/DisposableBravoOnline" --root "E:/ZoneM/.local/consume-online-01" --live --online
```

The fixture grants just one stock loaf to Alpha. After the real projection is acknowledged in SQLite, the runner waits for Alpha's complete `scene.txt` to advertise `u bread <token>`. The Lua probe waits for a newer native frame in the same scene generation so the production script has time to process the offer. It then invokes the existing `_G.CInventory__eat(bread)` pre-use hook once for the exact native item. The gate must return `false` and leave the stock use callback pending. The probe makes no direct engine eat call in online mode.

Require `U <token> 1` in the same scene, one deferred `actor_on_item_use` callback for that object and subsequent absence from actor inventory, online lookup and ALife. Check the authoritative `inventory_requests` row for Alpha and `use_<token>`. The payload must identify one bread use in the run that acknowledged the projection, and its allocation must reference that exact lot. This mode uses the normal authenticated `liveInventory` gear path to spend the item.

After the receipt and callback settle, interrupt only Alpha's connection. The same Alpha process must recover its character and world without receiving bread again. Then relaunch Alpha through the clean native start and verify the same absence. Bravo stays connected and receives no loaf. The final database must have one use receipt and one consumption unit.

## Offline preauthorized control

1. Alpha and Bravo start with zero native bread and independently authenticate. The disposable server grants Alpha one stock `bread` lot through the normal receipt and gear restoration path. The test requires the ledger owner, acknowledged receipt, projection run, and one exact native loaf with matching ALife and actor parentage. Bravo must have zero.
2. The runner cuts Alpha's loopback proxy while leaving Bravo's direct connection online. Only after the server observes Alpha leave does the trusted harness authorize one SQLite depletion operation. It checks the exact projected lot and commits the spend through the normal depletion API. Replay of that request must return the existing receipt.
3. After the debit, the private test command invokes Monolith's stock `actor:eat(item)` for the identified loaf on the disconnected native actor. This is the engine operation also used by the stock inventory. The test waits for the exact `actor_on_item_use` callback, then for the loaf to disappear from native inventory, online lookup and ALife. The native report is evidence that the authorized gameplay action executed. It cannot issue a grant or authorize a spend.
4. Alpha reconnects in the same game process with the same world and character. Neither actor receives another loaf and Bravo remains in its original session. The runner then quits Alpha cleanly and relaunches it through the existing fresh-game launcher path. Both actors still have zero bread. SQLite must contain the one original receipt, one projection record and one consumed unit of the original lot, with nothing transferred to Bravo.

The probe in either mode requires the disposable mailbox's `test.flag`. The offline command additionally requires the bridge's reconnect state. The online command requires the current authenticated scene. Both verify the exact object and dispatch only once per game process. They invoke stock entry points programmatically. Physical input and inventory animation remain outside this check.

Read `consume-live-report.json` in the output directory for the native item identity, checkpointed spend, use readback, character IDs and process IDs. The output retains the disposable SQLite database. Temporary invites, the probe scripts and the flags are removed after launcher exit. The launcher game directories retain their normal runtime artifacts. Use fresh disposable directories for another run.

A native-use failure after the debit fails the run and keeps the committed debit in the disposable ledger for diagnosis. The offline control covers restoration of a preauthorized spend. The online case covers server authorization for one stock section and reconnect after the confirmed native action. It leaves other gear and arbitrary offline client actions outside its scope.

## Reference decisions

- **CoP PvP `39c7348`.** `xrServer_process_event.cpp` routes `GEG_PLAYER_ITEM_EAT` to the server client. `Actor_Events.cpp::CActor::OnEvent` resolves the item, and `Inventory.cpp::CInventory::Eat` checks its inventory and native parent before `UseBy`. An empty item is marked for manual removal. The match path contains no durable consumable receipt or cold restore. The control keeps the existing-item and owner checks and uses the world ledger for the paid result.
- **xrRazom `8fe4b7a`.** `xrr_item_intent_send.cpp` recognizes an empty eatable leaving peer inventory and sends `XRR_INV_RM_CONSUMED`. `xrr_rpc_player_sync.cpp::xrr_handle_inv_item_op` resolves the sender's avatar, attempts to destroy its held entity, and removes the peer inventory row. `xrr_peer_db.cpp::XrrPeerDb::save` persists inventory in the save sidecar. ZoneM's independent client processes use the server-owned SQLite receipt here. The test's native readback does not replace that authority.
- **Pinned Monolith `5bfd2f8`.** The native quick-use and actor event paths in `ActorInput.cpp` and `Actor_Events.cpp` consult `_G.CInventory__eat` before applying stock use. The stock Anomaly inventory uses the same veto in `ui_inventory.script::Action_Use`. `CScriptGameObject::eat` calls `CInventory::Eat`, where `CEatableItem::UseBy` applies stock influence and decrements uses. The engine defaults stock bread to one use. The online probe calls the veto entry point and observes the later stock callback driven by the authorized production client. [Pinned references](references.md)

## Online native result on December 31

Both real games joined Cordon with no bread. The disposable server delivered a single ledger lot to Alpha. The normal pre-use callback blocked immediate consumption until a committed server receipt, followed by one deferred native use. During a 26-second outage and reconnect Bravo stayed online. A fresh Alpha process received no replacement and SQLite retained exactly one unit spent. All five checks passed on the expanded development path. This uses bread as the representative single-use section. The other 13 sections have stock-data and automated evidence, with their native run pending.

## Focused verification

```powershell
node --test test/consume-live.test.mjs test/native-use.test.mjs test/depletion.test.mjs test/transfer-recovery.test.mjs
```

Tests cover exact receipt validation, the production Lua gate and delayed absence, both paired sequences with simulated launchers, and the authenticated TCP scene using the real SQLite receipt and ordinary gear path. The previous offline live run passed all five checks on two Windows DX11 clients with a 26-second interruption. Alpha received and consumed one item while Bravo retained zero. Both same-process and cold reconnect restored that state with exactly one spend.

Add `--background SERVER_PACKAGE` to launch the disposable games under the Windows sibling monitor used in the [paired tests](playtest.md#background-paired-tests).

Recheck both references, pinned Monolith and the current production path under [AGENTS.md](../AGENTS.md) on each follow-up. Record real-client evidence and limits in the roadmap or its linked notes. Keep game data, private credentials and SQLite state outside Git and retain upstream notices if reusing code or assets.

## Hidden online run for all 14 foods

On Windows, stage the current launcher build in two idle disposable installs. Both `Game/gamedata/scripts/zonem.script` and `payload/client/gamedata/scripts/zonem.script` must match the current script. Start with fresh game mailboxes and zero items in both actors for all [14 verified sections](food-sections.md). Point `--background` at an existing Windows dedicated package containing `WorkerWindow.exe`. The helper hides the real DX11 game windows for the two child processes. The harness uses the private loopback TLS playtest server and the same trusted fixture grant path as the bread trial. The dedicated package supplies the window helper.

~~~powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/consume-live.mjs --live --online --all-foods --alpha 'E:\ZoneM\.local\DisposableAlphaOnline' --bravo 'E:\ZoneM\.local\DisposableBravoOnline' --background 'E:\ZoneM\.local\DisposableServerPackage' --root 'E:\ZoneM\.local\consume-all-live-01'
~~~

Use a new report directory outside both disposable installs. The launcher and dedicated packaging already include their existing food-path files. Rebuild or restage the launchers for the updated `zonem.script`. The new probe and matrix tests are checkout-only.

The run tests the sections sequentially. It requires one projected Alpha lot and its acknowledged receipt before requesting use, one native item with matching online and ALife ownership and one remaining use, and zero of the section on Bravo. The probe uses the production `CInventory__eat` hook. The original Anomaly predicate runs at that hook, then the matching server approval allows the deferred stock `actor:eat`. The probe reads that approval at or before the native callback, verifies exactly one callback for the object, then checks absence from the actor, online lookup and ALife. It waits ten seconds on the native clock after each callback before dispatching the next use. That covers the last 9,680 ms action in the stock `conserva` effect schedule inherited by the approved foods.

The run interrupts only Alpha's connection after all 14 uses, checks both inventories after reconnect, and checks them again after a cold Alpha launch. A passing `consume-live-report.json` contains 14 `foods` entries with the exact lot, native object, approved request and one-unit allocation. SQLite must contain exactly those 14 spends, with no stock transferred to Bravo. The trial measures authorization and native use and removal. Character stat deltas and visual effect rendering are outside its automatic checks.

The [reference decisions above](#reference-decisions) apply to the matrix. CoP's `CInventory::Eat` enforces native ownership and empties the item, xrRazom removes the consumed peer-held entity and its inventory row, and Monolith runs stock `CEatableItem::UseBy` with its native cleanup. ZoneM supplies the durable authorization before calling that stock path in an independent game. The client accepts online offers only for the exact [audited list](food-sections.md), and existing stock predicates still govern use.

Run `node --test test/consume-food-matrix.test.mjs test/consume-live.test.mjs test/native-use.test.mjs test/food-sections.test.mjs` for the offline and local integration checks. The matrix tests cover the real production Lua gate with mocked engine objects, the two-peer orchestration with SQLite, section-bound offers and replies, exact callback identity, stock veto, pacing and repeated callback detection. The live DX11 matrix passed on January 1.

The two-client test used `--online --all-foods` on Windows. Alpha used bread, breadold, conserva, tushonka, protein, tomato, sausage, corn, beans, chili, salmon, raisins, chocolate_p and nuts through the normal stock callbacks. Each use waited for its own approval and debited its lot once. Bravo stayed connected during the 26-second link interruption and Alpha’s subsequent process restart. Both games remained clear of the spent items, and SQLite retained 14 distinct single-unit debits. This run restarted one client and left the controller running.
