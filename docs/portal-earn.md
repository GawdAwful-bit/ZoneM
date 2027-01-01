# Earn the Marsh–Agroprom fare through stock trade

The worker's specified starter kit falls well short of 8,000 RU. `prepareGame` starts a Stalker on economy 1 with a PM and PDA and supplies no `new_game_money` override. The stock bootstrap adds ammunition for the PM. At full condition, even counting the PDA, ammunition and a loaded magazine, the specified kit has an optimistic Sidorovich value of **2,572 RU**. The actual sale can be lower.

An ordinary Stalker starts with 1,000 RU. On difficulty 1 and economy 1, the normal menu allows both the SVT-40 and BM16 for the full 1,000-point loadout budget. The starting kit also includes the PM. Stock `new_game_equippment` sets equipment condition to 75–85%, and Sidorovich's economy-1 buy factor is 0.25 before condition. The three weapons plus starting cash model **6,690–8,286 RU** at those endpoints. This estimate excludes loose ammunition and other gear and does not establish a guaranteed funded start. The real trade menu supplies the binding quote.

The stock `ui_mm_faction_select` startup supplies two full boxes per starter weapon because each box holds fewer than 30 rounds and the stock loadout has no ammo overrides. `itms_manager` creates separate full boxes. Sidorovich's `trade_generic_buy` inherits the `trasher` preset, whose exclusions leave the three starter ammo sections eligible. `utils_item.get_item_cost` prices ammo by remaining rounds and the same buy discount, and `TMode_Sell` floors the summed offer. The figures below use full boxes and exclude loaded rounds, spare gear and quest rewards.

| Loose starter ammunition | Boxes | Rounds total | Stock offer |
| --- | ---: | ---: | ---: |
| SVT-40 `ammo_7.62x54_7h1` | 2 | 20 | 700 RU |
| BM16 `ammo_12x70_buck` | 2 | 20 | 375 RU |
| PM `ammo_9x18_fmj` | 2 | 32 | 280 RU |

All six boxes add **1,355 RU**, bringing starting cash and the modeled sale to at least **8,030 RU** using the lowest saved weapon condition after 8-bit quantization. This estimate assumes both full boxes for each weapon remain eligible and in the rucksack. The native `chain385` rehearsal quoted **6,431 RU** for the weapons with 1,000 RU on hand. It recorded a **569 RU** shortfall and no sale. The `chain399` ammo-inclusive run reached the sell callback and stopped in the balance verifier. [Chain evidence and rerun](portal-earn-chain.md)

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

Run from `E:\ZoneM` with the stock local extractions and an archived-stock DX11 `Game` source. Use a new work directory for each test. The command without `--live` produces the stock kit and price comparison offline. Omit `--sell` from the live command to quote the offer. The standalone default permits the SVT-40, BM16 and PM. Repeated `--item` arguments replace that list with explicitly selected item sections already owned by the actor. The [chain](portal-earn-chain.md) explicitly includes all three loose ammo sections. If starting cash plus the quote is below 8,000 RU, the offer stays unsold. A successful funded `--sell` run publishes `purchaseCheckpoint` for the [paid-route rehearsal](portal-purchase.md) after clean shutdown and validation of the new Cordon save and its `.scoc` script-state companion. Ctrl+C requests shutdown of the disposable worker.

## What the trade evidence covers

- The worker reopens the archived save through the normal native save loader. The agent validates the Stalker, living seller, normal map-discovery condition, and undiscovered paid route before offering a sale. Stock `get_story_object('esc_m_trader')` resolves Sidorovich's placed `m_trader` object. His `esc_2_12_stalker_trader` profile supplies `dm_init_trader`. The temporary dialogue overlay moves that original topic to key `1`. A caption hook returns the original caption. Stock `dialogs_mlr.check_no_debt` and `dialogs.npc_is_trader` determine whether the trade menu opens.
- In the real stock Lua trade menu, the sidecar selects visible, eligible items from the actor's rucksack. It invokes `Cond_Move` and `Action_Move` and uses the stock sale grid's `GetCellCost`, which includes condition, discount and the individual objects in a stack. With `--sell`, it waits for the stock sell button to enable and checks the live offer again before invoking its original `TMode_Sell` handler. Stock Lua performs the item exchange and payment. The sidecar records each exchanged item and verifies the exact actor credit, unchanged infinite till and final ownership before publishing the result.
- Anomaly's stock Lua inventory overrides the engine trade menu through `ActorMenu_on_before_init_mode`. The original Lua exchange handler and the resulting native ownership changes provide the sale evidence. The separate engine `actor_on_trade` callback belongs to the engine menu path.

## Stock Sidorovich balance check

`chain399/earn/report.json` and the sidecar error recorded `sale-balance-mismatch` after `UIInventory:TMode_Sell` returned. The native log records clean shutdown. Stock `UIInventory:Print` has its debug print commented out, so the evidence contains neither the precise quote nor either post-sale balance. The start report gives the actor's 1,000 RU pre-sale balance, and reaching the sell callback requires a quote of at least 7,000 RU.

The stock `npc_profile.xml` maps `esc_2_12_stalker_trader` to the same specific character in `character_desc_escape.xml`, where `<money>` has `infinitive="1"` and a 1,000,000 RU starting value. The stock callback credits the actor and calls `npc:give_money(-tot_cost)`. Monolith reads the flag into `MoneyDef().inf_money`. `CInventoryOwner::set_money` uses `max(current, requested)` for that profile, so the negative payment leaves the till unchanged. The sidecar checks the loaded NPC's `profile_name()` alongside the story ID, class, proximity and partner identity. It checks the exact player credit and merchant balance after the callback, during ownership settlement and after closing the menu. [Monolith specific-character money](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/specific_character.cpp#L278-L283) · [Monolith till handling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/InventoryOwner.cpp#L638-L653)

Successful receipts include the seller profile and both observed till balances. If a balance check fails, `report.json` retains `sale-balance-mismatch` and a `saleBalance` object with the phase, quote, actor and seller IDs, and both accounts' before, observed after and expected after amounts. The chain stops at that report. The repeated checks must hold along with exact item IDs and sections, one original stock sale and final merchant ownership before a funded checkpoint can be used.

## Reference comparison and tests

- CoP `CTrade::TransferItem` derives the item price, sends `GE_TRADE_SELL` and `GE_TRADE_BUY`, and applies money through `set_money`. `xrServer::Process_event` handles owner rejection and take. The trade probe likewise verifies separate money and ownership outcomes with the target engine's till semantics. [CoP trade implementation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/trade2.cpp#L64) · [CoP server event handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L86)
- xrRazom `xrr_handle_trader_intent` derives the selling avatar from the sender. `xrr_host_process_sell` checks the avatar's item identity and restores rejected predictions. `xrr_trader_ready_arrived` applies the host-provided merchant balance to the peer. The ZoneM probe has one local owner and can verify the actual NPC and live inventory directly. [xrRazom peer intent](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_trade.cpp#L569) · [xrRazom profile and sale](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_trade_sync.cpp#L120-L260)
- Pinned Monolith `CUIGameSP::StartTrade` delegates to Anomaly's inventory, which checks the live offer and counterpart funds in `ui_inventory.script::TMode_Sell`. `CScriptGameObject::TransferItem` sends native sell and buy events for the same inventory object ID. `CWeaponAmmo::Cost` prices a native box by the round count. The harness uses full-box values for the offline estimate and waits for the engine's final ownership change for every offered box. [Monolith trade startup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/UIGameSP.cpp#L167) · [Monolith transfer binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_inventory_owner.cpp#L607) · [Monolith ammo cost](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponAmmo.cpp#L281)

```powershell
node --test --test-concurrency=1 test/portal-earn.test.mjs test/portal-earn-chain.test.mjs test/portal-purchase.test.mjs
```

The offline tests cover the pinned starter calculation, quote-only mode, the retained shortfall values, and exact credit and ownership for two ammo boxes in one sale cell. The balance cases cover incorrect credit, a merchant debit, later balance drift and a wrong profile. The remaining evidence is a native accepted sale, funded checkpoint and paid route.
