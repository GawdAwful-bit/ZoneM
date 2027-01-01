# Paired native Darkscape travel

`stagePairedRouteLive({ work, games: { alpha, bravo }, disposable: true })` stages one run for two separate disposable launcher `Game` directories. `work` is a new evidence directory. Stage before either launcher starts. The optional `audit`, `portalDir` and `unpacker` arguments select the pinned stock inputs used by `paired-route.mjs`.

1. Before host startup, checkpoint each disposable character to `paired.startPoses[role]` using the harness's existing world checkpoint API. Attach the normal character ID in the caller. Advertise Cordon and Darkscape with their ordinary supported worker configuration.
2. Call `paired.onEvent(role, message)` from the normal `.play({ onEvent })` callback. Set the role explicitly to `alpha` or `bravo`, regardless of profile ID.
3. Once both launch tasks are scheduled, await `paired.run({ signal, onState })`. The callback reports the verified phase and resolved evidence after each transfer. The promise returns the completed paired proof and rejects on a failed prerequisite, timeout or abort.
4. Close both launchers through the usual harness shutdown. After both `.play()` promises settle, call `paired.cleanup()` in the caller's `finally`. This removes the installed sidecars and their mailboxes while keeping the staged plan and archived traces under `work`.

```js
const paired = stagePairedRouteLive({ work, games: { alpha: alphaGame, bravo: bravoGame }, disposable: true });
// Use paired.startPoses.alpha and paired.startPoses.bravo in the normal checkpoint setup.
// Each controller.play onEvent calls paired.onEvent(role, message).
const proof = await paired.run({ signal, onState: recordPhase });
// After both controller.play promises settle, call paired.cleanup().
```

The four transfers are Alpha out, Bravo out, Alpha back and Bravo back. Each departure waits for both current peer views. The runner requires the same authenticated world, both initial Cordon checkpoints, every accepted bridge landing, separation after the first traveller, and reunion after the second. The gated native observer independently requires the real restrictor, default discovery, confirmation callback, native packet and three settled samples on the authored arrival. The paired observer corroborates the packet. A failed check or abort releases scripted input. `report.json`, `bridge.jsonl`, the tagged plan and the two native traces per client are kept for inspection.

The initial Cordon positions and exterior Darkscape waypoint come from the [continuous 32-leg rehearsal](portal-gated-drive.md#january-1-native-runs) with diagonal approaches. The starting checkpoint is the ordinary initial server placement. The copied driver reaches the stock UI with forward input and activates it with Enter. It removes the source-placement and worker-quit code. On the return, the actor walks from the authored Darkscape arrival to the observed exterior approach before entering the trigger. The connection between those points must pass live navigation graph and restrictor checks. Both the walk and the bridge transfers passed in two native runs.

## January 1 native evidence

Use two separate disposable launcher installs with no prior mailbox, a matching server package and three separate closed simulation directories. Keep the pinned stock route inputs in the locations listed in the [plan](paired-route.md). Start with the following command and repeat on fresh workers with `--lag` to include the relay.

```powershell
node harness/playtest.mjs --native --background --alpha $alpha --bravo $bravo --server $server --worker $cordon --garbage $garbage --darkscape $darkscape --portal-dir .local/mapdata8
```

The first attempt rejected old approach coordinates from the original four-direction planner. The updated checkpoints match the diagonal route actually observed in the 32-leg tour. Both subsequent runs passed all eight playtest checks and all four independently observed transfers. In each run the two launchers started different game processes. The same accounts separated and reunited twice without reconnecting. The server started Cordon and Darkscape once each. The unused Garbage directory satisfied the dedicated configuration and remained idle.

| Loopback configuration | Accepted movement updates | Rejected | Tick overruns | Worst server tick |
| --- | ---: | ---: | ---: | ---: |
| Direct TLS | 951 | 0 | 0 | 31.43 ms |
| TLS with 60 ms each way and 128 KiB/s limit | 946 | 0 | 0 | 34.84 ms |

No snapshots were skipped. These checks cover travel and player visibility on one PC. They do not validate cross-map NPC ownership or a second internet connection.

## Reference comparison

- CoP PvP `CLevelChanger::feel_touch_new` in `level_changer.cpp` sends the stock destination packet on living contact. `Level_network_messages.cpp` consumes `M_CHANGE_LEVEL` through disconnect and reconnect to the destination. [Pinned CoP PvP](https://github.com/OpenXRay/xray-16/tree/39c7348e42ff94b45c0924d093100af588664268/xrGame)
- xrRazom `xrr_intercept_level_change` suppresses requests during loading and forwards peer-originated travel to the host. The host broadcasts the load and clears readiness through `xrr_net_level_change.cpp`. ZoneM keeps separate launcher actors and worker levels, so the harness checks separation and reunion through the existing bridge. [Pinned xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp)
- Monolith dispatches `LevelPressAction` through normal level input and `CUIMessageBoxEx::OnKeyboardAction` routes Enter to the stock Yes handler. The harness reuses the previously verified disposable driver and the stock `ui_sr_teleport` callback. It observes `controller.play` events through `paired-route.mjs`, preserving the existing [`client/bridge.mjs`](../client/bridge.mjs) authority and load handling. [Pinned Monolith](https://github.com/themrdemonized/xray-monolith/tree/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame) · [Single-worker rehearsal](portal-gated-drive.md)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/paired-route-live.test.mjs test/paired-route.test.mjs test/portal-gated-drive.test.mjs
```
