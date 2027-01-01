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

## Follow stock emissions on the aligned boots

Use `--emission-basis` to verify the stock idle emission schedule across the same two native boots. Supply a stopped private trial with both save pairs and a fresh output root.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/clock-alignment.mjs --live --emission-basis --source 'E:\Test\DisposableGame' --prior 'E:\ZoneM\.local\align379' --root 'E:\ZoneM\.local\aligned-emission-idle1'
```

The follower lease stays parked in the Garbage copy while alignment runs. After three qualifying pairs, both Lua probes acknowledge a terminal handoff at stock rate 6 and restore the stock hazard methods. The runner then restores the original follower lease and lets the existing follower initialize on that Garbage boot. The coordinator reads fresh Cordon observer data, checks the Garbage basis and publishes the idle schedule. The pass requires native readback of both countdowns and zero starts.

## Follow the next natural event

The stopped `align393` pair is the closest retained checkpoint with native schedule evidence. Its Cordon observer read `2018-10-25 11:14:16.716` at idle rate 6. The stock psi-storm was due at `23:28:13.522` that day, about 7,340 wall seconds later. The stock surge was due at `23:31:37.522`, about 7,374 wall seconds later. The closest published deadlines in `emission194`, `emission328`, and `emission205` were about 9,585, 10,692, and 12,638 wall seconds away in their respective observations. `align393` still has both unlocked native and Marshal checkpoint pairs. The due times come from the last native observations. Cold loading and the stock managers can change the forecast.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/clock-alignment.mjs --live --emission-basis --require-active --seconds 300 --event-seconds 9300 --source 'E:\Test\DisposableGame' --prior 'E:\ZoneM\.local\align393' --root 'E:\ZoneM\.local\aligned-emission-active1'
```

Use a fresh output root. The 9,300-wall-second wait starts after the idle check. Alignment targets a 4-game-second bound before the handoff. After handoff both clocks run under stock control. The watch reads the source schedule to estimate the wait and polls at most every 200 ms when it is far from the observed deadline. It checks every 50 ms near the deadline, during a rate or phase change, and when the forecast is unavailable. The stock `update` methods compare native elapsed time with their persisted `_delta` and apply their usual eligibility checks. A forecast can pass without a start, so the test requires the source observer's real active event.

The first observed active event must pass the existing basis and Lua gates with fresh samples, a matching native calendar day and no more than 20 game seconds of skew or admission age. If that event expires or changes before admission, the proof fails and retains the event evidence. A process that reports a regressed observer sequence or a backward native clock also fails. A pass requires the Garbage stock follower to acknowledge the same kind and start anchor, count exactly one native start and report active rate 10 on the same boot. Shelter behavior, damage and recovery are outside this proof.

While an active proof waits, `clock-alignment-progress.json` is atomically replaced once a minute and at key outcomes. It holds the forecast, decision counts, first and latest clock pairs, largest observed skew, most recent idle rate anomaly and the first active witness if observed. Raw paired readback skew is diagnostic. Each start still requires the existing live basis checks. The snapshot stays below 32 KiB and preserves the last completed write if interrupted. `clock-alignment-report.json` adds the idle and active acknowledgements, bounded alignment history and worker shutdown results. The watch uses constant memory throughout the wait. Differences in native process uptime and frame timing can accumulate even at the same configured factor, so a successful idle handoff gives no guarantee of a qualifying active event hours later.

## Proposed integration

Before integrating a second-precision target behind an explicit worker policy, verify the same-boot active sequence in a native trial. Keep existing minute consumers on their current format. Derive the finer world phase from the stored epoch, and bind it to an independently observed native calendar day before it can control a worker. Use a single writer for coarse and fine correction, and require fresh paired native witnesses before enabling active emission follow. Retain the current 20-second gate and the existing hazard, pause, sleep, and save conditions.

A future optional native forward-millisecond API could avoid slewing in this case. It should mirror the monotonic ALife and environment update pair in the xrRazom implementation and receive separate save, actor-condition and stock-event tests. It is outside the Lua-only proof.

## References and evidence

- **CoP PvP.** `net_Export_GameTime` sends the exact match game and environment times and both rates. `net_import_GameTime` applies them under one match authority. ZoneM measures two independent single-player ALife clocks rather than importing a multiplayer match clock. [Server export](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L345-L352) · [Client import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_cl_base.cpp#L48-L67)
- **xrRazom.** `handle_time_sync` accounts for inbound queue wait and applies forward-only milliseconds via `xrr_apply_clock_delta_ms`. It handles time-factor authority separately. `handle_emission` accepts the active event and its anchor from the host. The Lua fixture also keeps the measured clock and the authoritative hazard event separate, with a bounded measurement interval to account for local mailbox delay. [World RPCs](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_world.cpp) · [Native millisecond correction](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_time_authority.cpp#L94-L120)
- **Pinned Monolith and stock Anomaly.** The single-player rate setter delegates to `CALifeTimeManager`, which rebases the running time when it sets the rate. The stock surge manager's periodic update may restore normal idle rate, which the probe records as an early yield. Both managers use the ALife calendar to evaluate their own starts. [Lua clock controls](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L264-L329) · [Native time manager](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_time_manager_inline.h#L11-L41) · [Existing worker and emission guards](worker-clock.md) · [Active follow prerequisites](emission-follower-basis.md)

The stopped native `align379` trial passed the isolated alignment. The initial signed Cordon-minus-Garbage interval was −36.760 to −35.999 game seconds. The final interval was −11.851 to −11.107 game seconds. The report records 62 normal releases and 14 early stock resets. Both workers exited with code 0 and released their private locks.

The stopped native `align393` trial passed the same-boot idle check. The signed interval narrowed from −18.242 to −17.490 game seconds to −11.891 to −10.956 game seconds. Both workers acknowledged handoff at stock rate 6. Garbage read back both authoritative countdowns with zero starts, and both workers exited cleanly. A native active follow is pending.

All 23 focused tests passed offline. They include terminal Lua handoff, idle and active acknowledgements, a simulated 9,300-second wait with accumulating skew and a temporary rate change, and refusal of a late or replaced first event.

```powershell
node --test test/clock-alignment.test.mjs test/clock-alignment-emission.test.mjs test/clock-alignment-watch.test.mjs test/worker-clock.test.mjs test/emission-follower-basis.test.mjs test/emission-follower.test.mjs
```

Recheck the pinned sources at each follow-up and record actual harness evidence. Keep game assets, private checkpoints and credentials out of Git and preserve upstream notices for reused material. [Workflow](../AGENTS.md) · [Pinned references](references.md)
