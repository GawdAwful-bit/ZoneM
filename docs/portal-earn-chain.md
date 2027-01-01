# Run the stock start, sale and route purchase in order

The opt-in chain runs three disposable DX11 workers one at a time. The first creates the normal 1,000 RU Stalker profile and finishes the Cordon → Marsh → Cordon trial. The second opens Sidorovich's stock trade UI and offers the SVT-40, BM16, PM and eligible loose starter ammunition as needed. It sells only when cash plus the stock quote covers the 8,000 RU fare. The third reloads the committed funded save, checks the original dialogue conditions, pays the exact fare, and verifies the Cordon → Marsh → Agroprom → Marsh → Cordon crossings. [Fresh start](portal-trade-start.md) · [Stock sale](portal-earn.md) · [Paid route](portal-purchase.md)

Use a new work directory on E: and an archived stock DX11 Game directory. Run from `E:\ZoneM` with the pinned local stock extracts. `--timeout-ms` accepts 10,000–180,000 milliseconds and defaults to 120,000 per native phase. Each worker writes its own `report.json` under `start`, `earn`, or `purchase`. A nonzero exit leaves the reports completed so far. On success the command prints the purchase report path. Ctrl+C from the same console marks the chain interrupted and prevents the next phase from starting.

The first rehearsal stopped in character creation with native worker exit `0xC0000005`. The stock menu handoff now leaves the close to the engine's queued start event. The chain reports a nonzero start-worker exit next to the failed checkpoint message and preserves the start report for diagnosis. Retry in a fresh work directory. The sale and purchase phases still require the verified starter checkpoint and the actual 8,000 RU stock quote and debit. [Menu handoff evidence](portal-trade-start.md#stock-menu-handoff-failure)

The retained `chain385` run created the stock Stalker, completed the Cordon–Marsh round trip and stopped with a valid checkpoint at Sidorovich. The sale worker opened the original trade menu and quoted 6,431 RU for the three weapons. With starting cash this totaled 7,431 RU, leaving a 569 RU deficit. The worker exited cleanly with the balance still at 1,000 RU. The chain stopped before purchase.

The same economy-1 starter loadout consumes exactly 1,000 points and includes six loose ammunition boxes. At stock full-box prices their combined offer is 1,355 RU. Two full SVT-40 boxes would add 700 RU to the retained quote. With all six boxes available, the offline lower estimate for a fresh run is 8,030 RU including starting cash and the lowest native saved condition roll. The native menu determines the actual quote and reflects any rounds used, partial boxes or refused items. [Stock offer calculation](portal-earn.md)

The retained `chain399` run passed the live 8,000 RU funding check and returned from the stock sell callback. The previous verifier required a merchant debit and stopped with `sale-balance-mismatch`. Stock Sidorovich has an infinite till, so Monolith retains his pre-sale balance. The run stopped cleanly and published no funded checkpoint. The retained report and engine log contain no observed post-sale balances. The updated report records expected and observed balances for both accounts on a mismatch. [Balance diagnosis](portal-earn.md#stock-sidorovich-balance-check)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$source = 'E:/Test/DisposableZoneM/Game'
$work = 'E:/ZoneM/.local/portal-earn-chain-cordon'
node harness/portal-earn-chain.mjs --live --source $source --work $work
```

To rerun only the sale on the retained checkpoint, use the same archived stock source and a fresh work directory.

```powershell
$start = Get-Content -Raw '.local/chain399/start/report.json' | ConvertFrom-Json
$earnWork = 'E:/ZoneM/.local/portal-earn-infinite-till-retry'
node harness/portal-earn.mjs --live --source $source --work $earnWork --save $start.checkpoint.save --sell `
  --item wpn_svt40 --item wpn_bm16 --item wpn_pm `
  --item ammo_7.62x54_7h1 --item ammo_12x70_buck --item ammo_9x18_fmj
```

Require `ok: true`, `trade.status: "sold"`, `trade.after` of at least 8,000, and `purchaseCheckpoint` in the earn report. Pass the reported checkpoint directory to `node harness/portal-purchase.mjs --live --source $source --work <new-purchase-dir> --checkpoint <purchaseCheckpoint>`. The sale stage publishes a new save with its `.scoc` companion after shutdown. The purchase worker revalidates both file fingerprints before loading. The chain compares the purchase's observed starting cash with the sale's observed closing balance.

## Evidence and limits

- Stock `all.spawn` object 15335 is an `m_trader` with `[story_object] story_id = esc_m_trader` and serialized specific character `esc_2_12_stalker_trader`. The stock Lua registry in `story_objects.script` reads the spawn INI and `_g.script::get_story_object` resolves the registered ID to an online object. The pinned `character_desc_escape.xml` profile grants `dm_init_trader` and `buy_route`. The focused fixture reads just that pinned spawn packet. Pinned Monolith `CSE_ALifeTraderAbstract::STATE_Read` reads the separate specific-character field, and `valid_saved_game` provides the native save check. [Monolith trader packet](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrServer_Objects_ALife_Monsters.cpp#L218) · [Monolith save binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/saved_game_wrapper_script.cpp#L34)
- CoP `CTrade::TransferItem` sends the native buy and sell events, and `xrServer::Process_event` routes ownership take and reject. xrRazom's `xrr_handle_trader_intent` derives the avatar from the sender, and `xrr_host_process_sell` checks host-known inventory and restores refused predictions. Pinned Monolith `CUIGameSP::StartTrade` delegates to the configured Lua menu before falling back to the engine trade menu. The isolated workers preserve the target Anomaly menu, sale and dialogue callbacks. Neither multiplayer reference uses this stock Anomaly fare or carries its stock dialogue state through a stopped worker save. [CoP transfer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/trade2.cpp#L64) · [CoP ownership events](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L86) · [xrRazom trader intent](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_trade.cpp#L569) · [xrRazom host sale](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_trade_sync.cpp#L220) · [Monolith trade startup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/UIGameSP.cpp#L167)
- The focused tests cover the stock identity fixture, full-box prices, two boxes in one sale cell, exact credit with an unchanged infinite till, and refusal on a wrong profile, balance or owner. The next native run needs verified ownership transfers and balances, a committed funded checkpoint, and a fresh worker that proves the exact fare debit and finishes the paid crossings.

```powershell
node --test --test-concurrency=1 test/portal-trade-start.test.mjs test/portal-earn.test.mjs test/portal-earn-chain.test.mjs test/portal-purchase.test.mjs test/portal-gated-drive.test.mjs
```
