# Paired launcher stash Use probe

The probe drives the installed client's bound Use action and observes the shipped read-only stash panel. Each player needs one correlated `view` request on the normal scene transport, an approved worker snapshot, and a native receipt for the panel. Each receipt verifies the actual showcase cell sections, one Use key callback, key release, unchanged actor inventory, and no ordinary box or item transfer callback. The probe also closes the observed panel and restores the original facing. It creates neither the displayed projection nor the displayed contents.

## Run the private pair

```powershell
node harness/playtest.mjs --native --background --stash-use --worker CLEAN_GAME --server SERVER_PACKAGE --alpha CUSTOM_ALPHA --bravo CUSTOM_BRAVO
```

Use Windows Node 24, a fresh server package built with the in-process `stashPlacement` forwarding, one compatible clean source Game for the persistent Cordon worker, and two distinct disposable installations of the matching custom render-only launcher package. The launcher roots need the private stash Use payload and main-script wiring. Start without `Game/appdata/zonem` in either launcher root. `--background` uses the packaged `WorkerWindow.exe`. Add `--geometry CORDON_GEOMETRY` to use the existing static geometry checks.

The runner creates loopback TLS invites for `alpha` and `bravo`. It adds `src/stash-scene.mjs` only to the isolated server copy and enables the stash policy through the in-process `run` option. The server config and default package keep their public behavior. The policy uses the ordinary account allowlist, allows only geometry-checked discovery and reads, and rejects placement on the network route. Both launchers first acknowledge an empty stash catalogue.

The fixture selects a floor and approach from the server-accepted Cordon poses, using the existing pair planning and reposition if required. It projects one backpack on the trusted worker actor under a separate fixture character with no login account. It verifies native retirement and checkpoints before spending that lot and placing one empty stock `inv_backpack` in the same SQLite world used by the server. Neither player's normal inventory delivery sees that backpack. Both launchers then discover the same box and open the stock snapshot through Use. The ordinary server restart later checks a fresh stash generation, an empty catalogue and absence of the old native intent. The report includes both launcher result IDs and preserved native receipt paths.

## Manual composition

1. Build two fresh custom-engine launcher roots using the existing experimental render-only Monolith build and matching ZoneM payload. Provision one persistent disposable Cordon worker. Use a private TLS server with `stashPlacement.enabled`, both private invite IDs in `playerIds`, trusted reach and worker policies, and a persistent SQLite world. [Launcher mode](stash-view-use.md) · [Authority policy](stash-network.md)
2. Prepare one stock stash through the existing trusted worker custody and placement path. Keep it registered in the exact SQLite world opened by the private TCP stash authority, and keep the same worker generation available for both clients. The older `--stash-pair` fixture writes a separate sidecar SQLite file and publishes a visual mailbox directly. Its stash does not appear in authenticated launcher discovery. Reuse its anchor planning and native custody control when composing the server-world fixture. Preserve the actual backpack spend, native tag and worker checkpoint. Obtain `expected` from a trusted `read` of that stash using an admitted handle. Keep `{container, position}` and the public `items` fields `id`, `section`, `revision`, `condition`, `count`, and `ammo`. [Existing fixture](stash-pair-worker.md) · [Worker materialization](stash-world.md)
3. Keep both idle actors in clear first-person reach of the same box. Use the stock camera-to-centre range and approved map geometry from the existing midpoint plan. Stage only `stageDisposableStashUseProbe` in each disposable game before launching. The launcher stages the actual projection, interaction and menu modules when passed `{ stashView: { disposable: true } }`. Skip the old projection overlay in this run because it stages a second copy of the projection script. The existing harness `onStart` creates `test.flag` in each mailbox. For other callers create it exclusively after launch starts and remove it during cleanup.
4. Forward each launcher's `onEvent` to its own `observeStashUse().onEvent`. Capture the current `{worldId, characterId}` from `welcome`, the accepted level and the scene generation from the current `stash-session` row. Call the runner after both native clients are admitted, the worker box has been published, and the trusted authority read has succeeded. Retain the per-run receipt paths in the paired report. Keep the games running until the probe returns, then stop the games and remove the staged probe files.

```js
import { observeStashUse, runPairedStashUse, stageDisposableStashUseProbe }
  from './stash-use-live.mjs';

// Before each disposable client starts.
client.stopStashProbe = stageDisposableStashUseProbe(client.game, { disposable: true });
client.stashObserved = observeStashUse();
const launcherOptions = {
  stashView: { disposable: true },
  onEvent(event) {
    client.stashObserved.onEvent(event);
    collectExistingPlaytestEvent(event);
  },
};

// After both launchers are online and the authority has read the existing box.
const stashUse = await runPairedStashUse({
  disposable: true,
  signal,
  expected,
  peers: clients.map(client => ({
    mailbox: client.dir,
    admission: client.stashAdmission,
    observed: client.stashObserved,
  })),
});
```

The runner requires both `stash-view.flag` and the existing disposable `test.flag`. It withdraws its owned request flags on exit and leaves the nonce-scoped `.result` files as evidence. The Lua observer releases a held key and restores facing on the next native update after cancellation. If a game has already exited, its process has released input. The empty-stash case proves that the actual empty panel opens and closes. A run with existing checkpointed stock rows also verifies that each panel displays those rows. Supply genuine worker and ledger contents for that case.

## Reference decisions and evidence

- **CoP PvP `39c7348`.** `xrGame/ActorInput.cpp::CActor::ActorUse` uses the engine's selected usable object and calls `StartCarBody` for the selected inventory box. `InventoryBox.cpp::OnEvent` applies replicated ownership changes. That path motivates observing the actual bound action and native inventory state on both clients. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** `UIGameSP.cpp::StartCarBody` requests the host container snapshot before invoking Anomaly's Lua menu override. `xrr_rpc_npc_trade.cpp::handle_container_open` schedules the host's native box response. The probe requires the same intent, approved response and menu evidence from each ZoneM launcher with independent game processes. [Pinned references](references.md)
- **Pinned Monolith `5bfd2f8`.** `ActorInput.cpp::CActor::ActorUse` and `UIGameSP.cpp::StartCarBody` require an actual usable `CInventoryBox` for the ordinary transfer menu. This test observes ZoneM's checked projection and stock showcase widgets in the shipped read-only panel. A real Monolith box remains on the worker. [Pinned references](references.md) · [Panel wiring](stash-view-use.md)

```powershell
node --test test/stash-use-live.test.mjs test/stash-launcher-use.test.mjs test/stash-pair-worker.test.mjs test/stash-world.test.mjs test/stash-scene.test.mjs
```

The focused tests exercise the private package layout, opt-in guards, stale mailbox reset, SQLite fixture ownership, receipt parsing and Lua observations using simulated worker and engine replies. The Windows DX11 trial passed all 75 checks with a fresh server package, Cordon worker and two independently installed clients. Both stock Use controls opened the same empty stash and both reconnected clients cleared the stale view. The first run caught a test mismatch. The native placement includes private level and game graph vertices, while the public position in `src/stash-scene.mjs` contains exactly level, x, y and z. The runner now compares those four fields and rejects any extras on the wire. Nonempty native contents, withdrawals and delivery still need live checks. Recheck the pinned implementations before the paired run and keep stock files, private invites and native saves outside Git. [ZoneM workflow](../AGENTS.md)
