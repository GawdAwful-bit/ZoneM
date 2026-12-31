# Stock stash probe

The probe exercises both stock Anomaly 1.5.3 player stash placement paths and Anomaly's stock Lua loot menu. It is intended for a disposable Windows client using the pinned Monolith engine. The equipped backpack action moves eligible inventory objects into its new stash. Use a fresh test character or disposable save and discard that game state afterward.

## Prepare the overlay

The overlay uses the extracted stock `item_backpack.script` from `.local/unpacker/scripts/scripts` by default. Supply `--stock` to select another copy of the same verified script. The command checks the stock source fingerprint and writes the overlay to a new directory.

```powershell
node harness/stash-probe.mjs overlay --output .local/stash-probe-overlay
```

The generated `gamedata/scripts` contains the probe and a loose copy of the stock backpack script with two observation calls. Use it only in the disposable client's loose scripts directory and only if both filenames are available. The existing game archives and tracked client scripts are read separately by the normal game workflow.

For a paired runner, `stageDisposableStashProbe(clientRoot, { disposable: true })` stages both files and returns a cleanup function. Call it before launching the disposable client, then invoke the cleanup function after the client exits. It refuses either existing destination and removes only files whose contents still match the overlay. The wrapper has no game launch or configuration logic.

## Run and collect

Create `test.flag` in the disposable client's `appdata/zonem` mailbox as in the paired harness. Start the game through the existing runner and wait for the live actor on a safe map. Keep the actor near the test and the inventory UI free of manual input until the probe finishes.

```powershell
node harness/stash-probe.mjs run --mailbox .local/DisposableClient/appdata/zonem
```

For integration, call `runStashProbe(client.dir, { signal })` from the paired runner. It writes a single request identified by a unique run token. Lua requires the flag and consumes the request before creating fixtures. Removing the flag disables further test actions. Do not run two requests against the same client concurrently. The runner returns actor and fixture native IDs, both stash native IDs and consumed backpack IDs, the equipped-action trigger ID, map and graph vertices, item observations and both verified transfers. The mailbox keeps `stash-probe-<run>.txt` for diagnostics if the caller needs to copy it to artifacts.

The probe exercises the following stock entry points.

1. Give the actor one `itm_backpack` and one `bandage`. Open the stock backpack action dialog with `item_backpack.func_stash` and invoke its actual accept handler. Require the box ID from stock placement and subsequent absence of the exact source bag.
2. Open the stock box with Monolith's `box:use(actor)` binding. Require the stock `UIInventory` loot window to be visible and bound to the box. Invoke the window's ordinary move condition and action for the exact bandage cell in each direction. Pass only after the adapter observes both transitions, the intervening box contents, and the same item back under the actor's native ownership. The observer cancels automatic deletion and refund of the empty named test box.
3. Equip a second `itm_backpack` in script slot 13 and dispatch the stock `actor_on_item_use` callback with the separate `itm_actor_backpack` trigger. Require the stock-created box and exact consumed backpack, then wait for the stock deferred transfer to put the same bandage into the equipped stash.

The driver calls stock UI handlers programmatically. It requires the stock Lua inventory menu for exact cell selection and fails the menu phase if that window is unavailable. It makes no assertion about human input, a second player's projection, ledger ownership or save recovery. The observed numeric IDs have scope within the running client.

## Automated verification

```powershell
node --test test/stash-probe.test.mjs test/containers.test.mjs
```

The mock runs the embedded Lua 5.1 observer and driver through both stock-facing paths. The overlay test checks the two insertions and refuses a conflicting file when the pinned extracted script is available. Tests also reject stale runs and mismatched IDs. Live validation remains pending.

## Live Cordon verification

The paired Windows run with `--native --stash --held --firing --reload` placed a named backpack, opened the stock Lua loot menu, deposited and withdrew the same bandage and verified that it left the first box. The equipped backpack then put that bandage into a different native box containing four objects. The first attempt timed out waiting for a response. The probe now consumes one request generation in memory and completes a response with an END line without requiring the game's Lua runtime to remove or rename files.

These are local Anomaly interactions under a disposable test flag. Shared ownership, concurrent users and server-side recovery of those boxes remain separate checks.
