# Native Marsh–Agroprom purchase rehearsal

The opt-in harness buys the Marsh–Agroprom route from Sidorovich, then drives Cordon → Marsh → Agroprom → Marsh → Cordon. The Cordon connectors still require default discovery. The two paid legs require an observed stock purchase and live saved discovery for the leg. Each crossing uses the existing native contact, confirmation, packet, and settled-arrival checks.

## Prepare a natural checkpoint

Use a disposable **Stalker** game with ordinary economy and open-all-routes disabled. A fresh Stalker has 1,000 RU from the stock new-game menu. The largest stock faction budget is 3,000 RU, below the 8,000 RU fare. The harness needs a progressed checkpoint with at least 8,000 RU earned in ordinary play.

Visit Marsh using the normal Cordon gate and return to Cordon, or visit Agroprom through the stock Cordon–Garbage–Agroprom route. Stock `is_map_discovered("agr", "mar")` must recognize either endpoint. Keep both directions of the paid pair undiscovered. Save on foot in Cordon within 3 metres of the available stock Sidorovich. The sidecar resolves his `esc_m_trader` story ID, and his `esc_2_12_stalker_trader` profile supplies `buy_route`. Close the talk window before saving. The expected checkpoint is a committed ZoneM Cordon worker save from a stopped disposable worker. Supply its `zonem-l01_escape.json`, current `.scop`, and matching `.scoc` if the manifest includes one. The launcher validates the copied fingerprints before starting the game. [Automated start, sale and purchase](portal-earn-chain.md)

## Run

Run from `E:\ZoneM`. Replace the example paths with a verified stock DX11 `Game` directory and your archived checkpoint directory. Use a new work directory for each run. All three paths are on E:.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/portal-purchase.mjs
$source = 'E:/Test/DisposableZoneM/Game'
$checkpoint = 'E:/Test/ArchivedCordonSave'
$work = 'E:/ZoneM/.local/portal-purchase-marsh-agroprom'
node harness/portal-purchase.mjs --live --source $source --checkpoint $checkpoint --work $work
Get-Content -Raw "$work/report.json"
```

The first command after setting the temporary directory prints the plan offline. Live mode clones the source and stages the checkpoint in the new worker. It expects the purchase dialogue, route scripts, and pricing data in the stock archives. `--timeout-ms` accepts 10,000–180,000 milliseconds and defaults to 120,000 per phase. The rehearsal uses native keyboard input and needs no desktop automation. Avoid manual input during the run. Ctrl+C ends the rehearsal and requests worker shutdown. The report includes the exact debit, per-leg evidence, and shutdown status.

## What the purchase proves

- The script opens the normal stock talk window with the verified seller. The disposable XML overlay changes topic and answer ordering so key `1` selects `buy_route` and then phrase `29`. A caption hook returns the original caption and observes when the topic is displayed. The stock predicates, text, graph, speaker order, action, and price stay in place. The driver waits for the stock `check_route_and_money_agr_mar` predicate and the rendered phrase before pressing `1` a second time.
- The observer witnesses the engine invoke `txr_routes.open_route_and_money_agr_mar` with the living Stalker and Sidorovich in the stock `buy_route` dialogue. It checks that neither direction was discovered before the action, that exactly 8,000 RU was taken, and that the stock action saved discovery for both directions. The proof is written after the dialogue closes.
- The paid gate requires the same actor, the purchase receipt, a live saved `routes_<id>` flag, and a false stock `scan_route` result. A default-discovered route or open-all-routes state cannot substitute for the purchase proof. The test uses two independent native changer packets and checks the stock arrival on each paid leg. Existing test-only placement near the portals is reused. NPC talk begins from the prepared checkpoint.

## References and verification

- CoP `CUITalkWnd::AskQuestion` and `SayPhrase` route native answer selection through the phrase manager. Its `CLevelChanger` dispatch and client reconnect cover the separate map transition. CoP's match paths have no stock Anomaly route purchase. [CoP dialogue](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ui/UITalkWnd.cpp#L269) · [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L112)
- xrRazom `xrr_intercept_level_change` forwards a peer's travel request after its load hold, closes stale dialogs before transition, and `xrr_level_handle_peer_request` validates the graph vertex before the host transition. That shared-level flow observes no independent proof of the player's stock dialogue payment. The ZoneM rehearsal is scoped to one disposable native actor. [xrRazom peer and host](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L220)
- Monolith `CPhraseDialogManager::AddAvailableDialog` evaluates the native topic gate before sorting by priority. `CPhraseDialog::SayPhrase` checks the available reply predicates, orders the replies, and executes the selected phrase's actions. `CUITalkDialogWnd::AddQuestion` assigns the number-key accelerators. The purchase proof uses those original paths before the [existing native portal driver](portal-gated-drive.md). [Monolith topic manager](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/PhraseDialogManager.cpp#L93) · [Monolith phrase path](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/PhraseDialog.cpp#L85) · [Number-key input](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UITalkDialogWnd.cpp#L175)

```powershell
node --test --test-concurrency=1 test/portal-purchase.test.mjs test/portal-gated-drive.test.mjs test/portal-gated-batch.test.mjs test/paired-route-live.test.mjs
```

The offline checks use the pinned stock plan and exercise the exact debit, failed admission, already-discovered rejection, and paid-versus-default gate evidence. The first native run still needs a naturally funded checkpoint and confirmation that the DX11 executable dispatches the two numbered questions as expected.
