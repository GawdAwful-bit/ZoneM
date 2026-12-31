# Paired live AK-74 probe

Use two disposable Cordon clients with the integrated `zonem_loadout` renderer and the normal paired test bridge. Alpha must have an empty rifle slot and zero native `wpn_ak74` items before this probe. Stage the sidecars before launching either client. Arm them after both clients are online and already render each other. The live probe uses the existing `test.flag`, `replica.txt` and `link.txt` gates and an independent nonce for each paired run. [Helper](../harness/loadout-live.mjs), [Lua sidecar](../harness/loadout-live.script).

## Running the paired test

Add `--loadout` to a private `--native --worker STOPPED_CORDON_WORKER` paired test. The harness stages its scripts, waits for both clients to render their peer, exercises normal walking and restore commands, and removes both sidecars after exit. Use a separate run for combat, map travel and other inventory trials.

## What passes

- Alpha's sidecar creates one stock `wpn_ak74` using `alife_create_item` and records its server entity ID and name. It checks the online object, the owning actor and the inventory count before drawing that exact instance with the stock slot API. It waits for the native idle HUD state after draw, then requires zero attached addons and zero installed upgrades from `zonem_loadout.inspect_weapon`. A dirty fixture fails the test before equip. [Native loadout diagnosis](renderer-loadout.md#local-inventory-report).
- Bravo's sidecar finds Alpha's regular `zonem_held_gun` drawing under the remote body. `inspect_held` ties the visible child to the exact weapon section. It checks native attachment visibility, the stock hand parent, and the actual scope, suppressor and launcher bone IDs and visibility. It measures the gun and hand transforms in world space. A visible addon fails immediately. [Renderer draw inspection](../client/gamedata/scripts/zonem_render.script#L1185).
- After the existing Alpha `walk` step, fresh Bravo measurements must show a slot-2 armed movement clip, at least 0.12 m of horizontal movement of the remote body and at least 0.10 m of horizontal gun movement. The gun stays 0.145–0.205 m from the hand anchor and its forward axis must have a dot product of at least 0.94 with the stock finger direction. The production grip and peer movement supply the measurements.
- The exercise restores Alpha's position through the caller's usual test command, switches back to the previously active slot, and releases only its original owned fixture. The cleanup receipt requires the server object and native inventory copy to disappear. If the game or link drops before acknowledgement, report cleanup as failed and discard the disposable game state.

The result includes Alpha's native facts, Bravo's first valid draw, movement and grip evidence, and the fixture cleanup acknowledgement. This probes renderer and native item state. An inventory cell screenshot and other AK variants need separate live checks.

## Reference and verification

- The original CoP weapon imports native addon flags and updates its own mesh visibility. Its inventory activates a weapon in a slot. The live test lets the local actor do that through the stock API and independently reads the peer attachment. [CoP weapon flags](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L518-L531), [CoP slot activation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Inventory.cpp#L501).
- xrRazom's avatar applies the active slot and addon state to a weapon mirror. Its item snapshots carry upgrade IDs separately. This probe checks both the native item facts and the ZoneM peer visual at their respective endpoints. [xrRazom equipment application](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L565-L593), [xrRazom item snapshot](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_snapshot.cpp#L641-L665).
- Pinned Monolith exposes `make_item_active`, native installed-upgrade enumeration and world-space attachment bone methods. The probe uses those bindings and leaves the scene and renderer in control. The stock world AK-74 mesh audit established the addon bone IDs used by the probe. [Monolith inventory bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object_script3.cpp#L315-L331), [Monolith attachment bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_script.cpp#L60-L87), [stock mesh audit](renderer-loadout.md#stock-evidence).

```powershell
node --test test/loadout-live.test.mjs test/renderer-loadout.test.mjs test/renderer.test.mjs test/replicas.test.mjs
```

These tests exercise the disposable Lua sidecar and the paired mailbox driver with mocks, plus the renderer regressions. Native spawning, grip measurements and cleanup await the integrated two-client DX11 run.
