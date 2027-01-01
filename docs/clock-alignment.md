# Sub-minute clock alignment proof

The hidden `clock327` trial measured 59 paired observations after the Garbage cold load. Both workers agreed on the calendar day and the minute difference stayed within one minute. Two sampled mailboxes in minute 640 showed Cordon at `10:40:47.820` and Garbage at `10:40:24.192`, a raw difference of 23.628 game seconds. These mailboxes were sampled independently. The minute-based `matched` receipts could not resolve that offset, and the existing active-emission gate requires a difference no greater than 20 seconds.

ZoneM's SQLite clock already has a persisted wall-clock epoch. `openWorld.clock()` currently floors elapsed time to a game minute before `syncClock()` sends it to workers. The Lua worker aligns minutes with whole-minute forward jumps or a slower rate. Pinned Monolith's `level.change_game_time` accepts only days, hours and minutes. The fractional part may therefore differ indefinitely when both workers report the same minute and run at the same stock rate.

## Run the isolated proof

Use Node 24 and the existing Windows worker hiding helper. Supply a stopped disposable base Game, a completed stopped clock trial with both native save pairs, and a new output directory.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/clock-alignment.mjs --live --source 'E:\Test\DisposableGame' --prior 'E:\ZoneM\.local\clock327' --root 'E:\ZoneM\.local\clock-alignment-run1'
```

Add `--require-correction` to require a baseline whose entire uncertainty interval is beyond the existing 20-second emission threshold and a completed correction before the pass. With that option the runner refuses an already close baseline before applying any pulse. Worker restarts can change the baseline relative to the earlier trial. The default runtime limit for comparison is 180 wall seconds. `--seconds` sets a different bound. The input trial remains read-only.

The runner verifies and copies the current native and Marshal save pair for each level. It boots the copies with existing worker clock control off. It neither starts a server nor loads another world profile or listener. Both workers carry private per-boot scopes and cannot resume the same probe after a Lua VM replacement.

## Measurement and guardrails

- Each paired request asks both native actors to capture their ALife calendar, including milliseconds, at stock rate. The supervisor bounds sample time between request publication and receipt using one monotonic clock. It extrapolates at the common stock rate and keeps the full feasible interval for the signed difference. It rejects old, wrong-scope or slow pairs rather than matching process-relative uptimes.
- The fixture waits for regular idle ALife, an initialized living actor, no weather effect, no stock time-forward marker, and more than 60 game seconds until each stock hazard is due. It only admits same-day pairs with an upper skew bound of 55 game seconds. This is a sub-minute proof after coarse alignment. It makes no calendar repair.
- When a fresh pair proves one worker leads, the controller leases that worker a single slowdown from 6 to 5.4 for 650 ms of native update time. The clock continues forward. The probe makes no time jump and does not write weather or hazards. Each next pulse requires a new pair and a sample token less than 600 ms old in the receiving worker. A native stock reset to 6 can end the pulse early. A different rate is treated as another writer and is left alone.
- The stock surge and psi-storm `start` functions capture the previous rate **before** dispatching their public pre-start callbacks. The private wrappers release the probe's owned rate before calling the original function with its existing arguments and return values. They neither veto a start nor change its effects. Sleeping, unloading, a save request, an expired pulse or a failed guard also releases or retires the probe. A stalled native worker cannot prove timely release. The runner attempts to drain an in-flight pulse and reports any unverified shutdown; all resulting saves are disposable copies.
- A pass requires three consecutive stock-rate pairs whose full skew intervals fit within 12 game seconds, separated by one wall second. The report also preserves the baseline, each completed pulse and its release, and shutdown results. This demonstrates idle clock convergence. It does not prove that an active hazard will arrive in-window, and it does not change the existing active-follow admission rule.

Read `clock-alignment-report.json` in the new root. The Lua probe blocks a worker with a production clock-mode or emission-follow mailbox. Only the test copies get the extra script.

## Proposed integration

If the hidden proof passes, put a second-precision clock target behind a new explicit worker policy. Keep existing minute consumers on their current format. Derive the finer world phase from the stored epoch, and bind it to an independently observed native calendar day before it can control a worker. Use a single writer for coarse and fine correction, and require fresh paired native witnesses before enabling active emission follow. Retain the current 20-second gate and the existing hazard, pause, sleep, and save conditions.

A future optional native forward-millisecond API could avoid slewing in this case. It should mirror the monotonic ALife and environment update pair in the xrRazom implementation and receive separate save, actor-condition and stock-event tests. It is outside the Lua-only proof.

## References and evidence

- **CoP PvP.** `net_Export_GameTime` sends the exact match game and environment times and both rates. `net_import_GameTime` applies them under one match authority. ZoneM measures two independent single-player ALife clocks rather than importing a multiplayer match clock. [Server export](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L345-L352) · [Client import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_cl_base.cpp#L48-L67)
- **xrRazom.** `handle_time_sync` accounts for inbound queue wait and applies forward-only milliseconds via `xrr_apply_clock_delta_ms`. It handles time-factor authority separately and keeps the active emission anchor separate from scheduling. The Lua fixture uses the same distinction between a measured clock and a hazard event, with a bounded measurement interval to account for local mailbox delay. [Time sync](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_world.cpp#L604-L642) · [Native millisecond correction](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_time_authority.cpp#L94-L120)
- **Pinned Monolith and stock Anomaly.** The single-player rate setter delegates to `CALifeTimeManager`, which rebases the running time when it sets the rate. The stock surge manager's periodic update may restore normal idle rate, which the probe records as an early yield. Both managers use the ALife calendar to evaluate their own starts. [Lua clock controls](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L264-L329) · [Native time manager](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_time_manager_inline.h#L11-L41) · [Existing worker and emission guards](worker-clock.md) · [Active follow prerequisites](emission-follower-basis.md)

All 11 focused tests passed offline with `node --test test/clock-alignment.test.mjs test/worker-clock.test.mjs test/emission-follower-basis.test.mjs`. The new fixtures cover the paired uncertainty bound, a simulated 24-second lead, stale and repeated commands, early stock release, external rate takeover and the native Lua wrapper calling the stock start at rate 6. The hidden native alignment trial remains pending. Recheck the pinned sources at each follow-up and record actual harness evidence. Keep game assets, private checkpoints and credentials out of Git and preserve upstream notices for reused material. [Workflow](../AGENTS.md) · [Pinned references](references.md)
