# Earn the Marsh–Agroprom fare through stock trade

The worker's specified starter kit falls well short of 8,000 RU. `prepareGame` starts a Stalker on economy 1 with a PM and PDA and supplies no `new_game_money` override. The stock bootstrap adds ammunition for the PM. At full condition, even counting the PDA, ammunition and a loaded magazine, the specified kit has an optimistic Sidorovich value of **2,572 RU**. The actual sale can be lower.

An ordinary Stalker starts with 1,000 RU. On difficulty 1 and economy 1, the normal menu allows both the SVT-40 and BM16 for the full 1,000-point loadout budget. The starting kit also includes the PM. Stock `new_game_equippment` sets equipment condition to 75–85%, and Sidorovich's economy-1 buy factor is 0.25 before condition. The three weapons plus starting cash model **6,690–8,286 RU** at those endpoints. This estimate excludes loose ammunition and other gear and does not establish a guaranteed funded start. The real trade menu supplies the binding quote.

## Prepare and run

Use the [fresh stock checkpoint harness](portal-trade-start.md) or prepare a private Stalker save with open-all-routes disabled. Visit Marsh by the ordinary Cordon gate and return, or visit Agroprom through Garbage. Keep the Marsh–Agroprom route undiscovered. Save on foot in Cordon within 3 metres of Sidorovich, close the game, and archive the `.scop` and its matching `.scoc` if present. Put the weapons in the rucksack so the stock trade grid can offer them. The run needs no manual input after this checkpoint. [Automated start, sale and purchase](portal-earn-chain.md)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/portal-earn.mjs
$source = 'E:/Test/DisposableZoneM/Game'
$save = 'E:/Test/ArchivedSaves/cordon-at-sidorovich.scop'
$work = 'E:/ZoneM/.local/portal-earn-at-sidorovich'
node harness/portal-earn.mjs --live --source $source --save $save --work $work --sell
Get-Content -Raw "$work/report.json"
```

Run from `E:\ZoneM` with the stock local extractions and an archived-stock DX11 `Game` source. Use a new work directory for each test. The command without `--live` produces the stock kit and price comparison offline. Omit `--sell` from the live command to quote the offer. The default list permits the SVT-40, BM16 and PM. Repeated `--item` arguments replace that list with explicitly selected item sections already owned by the actor. The ordinary trading restrictions still apply. If starting cash plus the quote is below 8,000 RU, the offer stays unsold. A successful funded `--sell` run publishes `purchaseCheckpoint` for the [paid-route rehearsal](portal-purchase.md) after clean shutdown and validation of the new Cordon save and its `.scoc` script-state companion. Ctrl+C requests shutdown of the disposable worker.

## What the trade evidence covers

- The worker reopens the archived save through the normal native save loader. The agent validates the Stalker, living seller, normal map-discovery condition, and undiscovered paid route before offering a sale. Stock `get_story_object('esc_m_trader')` resolves Sidorovich's placed `m_trader` object. His `esc_2_12_stalker_trader` profile supplies `dm_init_trader`. The temporary dialogue overlay moves that original topic to key `1`. A caption hook returns the original caption. Stock `dialogs_mlr.check_no_debt` and `dialogs.npc_is_trader` determine whether the trade menu opens.
- In the real stock Lua trade menu, the sidecar selects visible, eligible items from the actor's rucksack. It invokes `Cond_Move` and `Action_Move` and uses the stock sale grid's `GetCellCost`, which includes condition, discount and the individual objects in a stack. With `--sell`, it waits for the stock sell button to enable and checks the live offer again before invoking its original `TMode_Sell` handler. Stock Lua performs the item exchange and payment. The sidecar records each exchanged item and verifies the actor credit, trader debit, and final ownership before publishing the result.
- Anomaly's stock Lua inventory overrides the engine trade menu through `ActorMenu_on_before_init_mode`. The original Lua exchange handler and the resulting native ownership changes provide the sale evidence. The separate engine `actor_on_trade` callback belongs to the engine menu path.

## Reference comparison and tests

- CoP `CTrade::TransferItem` derives the item price and sends `GE_TRADE_SELL` and `GE_TRADE_BUY`. `xrServer::Process_event` handles owner rejection and take, and the actor inventory consumes the corresponding events. The engine callback is a separate observation of this path. [CoP trade implementation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/trade2.cpp#L64) · [CoP server event handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L86)
- xrRazom `xrr_handle_trader_intent` derives the selling avatar from the sender. `xrr_host_process_sell` checks the item identity against the avatar's holdings before transferring it and restores rejected predictions. The ZoneM trade probe uses one private native owner and therefore verifies the original local NPC exchange. [xrRazom peer intent](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_trade.cpp#L569) · [xrRazom host transfer](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_trade_sync.cpp#L220)
- Pinned Monolith `CUIGameSP::StartTrade` starts the stock trade flow. `CUIActorMenu::OnBtnPerformTradeSell` uses the offered items' price and counterpart funds in the engine menu. The target stock Anomaly Lua menu has equivalent offer and funds checks in `ui_inventory.script::TMode_Sell`. The early worker settings come from `prepareGame`. [Monolith trade startup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/UIGameSP.cpp#L167) · [Monolith sell handler](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UIActorMenuTrade.cpp#L608) · [ZoneM bootstrap](../launcher/controller.mjs#L308)

```powershell
node --test --test-concurrency=1 test/portal-earn.test.mjs test/portal-purchase.test.mjs
```

The offline tests cover the pinned starter calculation, unchanged trade predicates, exact sale receipt, quote-only mode, shortfall, debt, denied items, missing map progress, and missing final ownership. A native run is still needed to measure the ordinary starter offer, verify the dialogue-to-trade dispatch, and publish the first funded checkpoint.
