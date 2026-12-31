# Client playtest powers

The ZoneM client calls `zonem_admin.frame(now, active)` on each actor
update, before sampling the pose. `now` is the game clock in
milliseconds. `active` must be true only while the local actor is
in an active ZoneM session. Call `zonem_admin.reset()` on teardown.
`god()` and `noclip()` return the applied local mode states for
ZoneM damage, downing, and pose logic.

## Mailbox

Atomically replace `appdata/zonem/mod.txt` with one line.

~~~text
f1000000-0000-4000-8000-000000000001 1 0 medkit 2
~~~

The fields are UUID, God mode, noclip, item section, and quantity. Use
`0` or `1` for each mode. Use `- 0` for no item, or a valid stock
item section and a count from 1 to 10. Each line carries the complete
desired mode state.

Keep one command outstanding. The client writes `UUID ok` or
`UUID failed` to `mod-ack.txt`. It polls every 100 ms and records
the outcome before writing the acknowledgement. An identical UUID can
get its receipt again without reapplying the command. UUIDs are compared
without case. This deduplication lasts for the Lua module's lifetime.
A surviving acknowledgement also fences its UUID when a new Lua module
loads. The bridge clears both mailbox files on session teardown and
uses fresh UUIDs for new commands.

## Engine behavior

| Power | Original CoP PvP | xrRazom and ZoneM |
| --- | --- | --- |
| God mode | The debug actor flag is read by the condition code. MP invincibility is tracked separately in match player state. [CoP actor conditions](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorCondition.cpp) · [CoP actor hits](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor.cpp#L478-L494) | xrRazom temporarily sets the runtime flag during join and leaves the user's `g_god` flag alone. ZoneM uses `g_god` when registered, checks readback, and restores the prior value on reset. Where the command is absent, ZoneM uses Anomaly's `actor_on_before_hit` veto. The veto alone misses ongoing condition loss. In 0.6.5 the client also remembers the actor's actual health on activation and raises that floor after healing. On each protected update it restores losses using Monolith’s absolute `health` property (`script_game_object_script2.cpp`, `CEntityCondition::SetHealth`). The death veto uses the same floor. Disabling protection or replacing the actor clears it. Injuries and radiation can still need treatment. ZoneM's own damage and downing code checks `god()` separately. [xrRazom join shroud](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L548-L576) · [Monolith command registration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/console_commands.cpp#L2919-L2948) |
| Noclip | The debug fly handler uses bound movement commands, camera yaw, and the real actor's movement controller. [CoP fly handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorInput.cpp#L634-L701) | xrRazom retains the debug-only handler. Its general actor position setter can skip collision correction. ZoneM uses that shipped Lua binding to drive the actual actor's position at 6 m/s in three axes, with a capped time step and normalized diagonal movement. Read both bindings for forward, back, strafe, jump and crouch. Hold the last flight point between commands, with zeroed velocity. When the mode ends, stop driving position and let the engine resume ordinary movement from there. The physics body remains present between updates. [xrRazom fly handler](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/ActorInput.cpp#L837-L907) · [Position binding implementation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/script_game_object2.cpp#L469-L496) |
| Give item | The match server resolves a purchase/loadout item and spawns it under the owning actor. [CoP deathmatch grant](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_deathmatch.cpp#L1035-L1058) | xrRazom distinguishes actor-parented creation from general world creation and observes the actor-parented inventory path. As the stock Anomaly debug spawner does, ZoneM uses `alife_create_item` with the local actor. It checks the section, native inventory class, and returned ownership, and tries to release items already granted if a later grant fails. A quantity counts stock items or ammo boxes. [xrRazom ALife creation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_simulator_script.cpp#L694-L726) · [xrRazom item grant using stock Lua](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/mod_patches/xrr_patch_rf_packages.script#L87-L94) |

The stock script references are `_g.script` for the native hit callback
and `alife_create_item`, `itms_manager.script` for actor-parented
creation, and `ui_debug_launcher.script` for the inventory spawn action
and native item classes. Their unpacked paths are under
`.local/unpacker/scripts/scripts/`. The tested branch pins and local Git
commands are in [references.md](references.md).

## Verification

~~~powershell
node --test test/playtest-powers.test.mjs
~~~

The Lua fixtures verify native God readback and restoration, the
fallback hit veto, three-axis movement with a secondary bind, mode
cleanup and duplicate or partially failed grants. For live validation,
use a disposable client and compare actor coordinates while flying
through a wall, hovering, and moving up and down. Turn flight off over
clear ground and verify ordinary physics. Verify native God and the
fallback on their respective builds, give an item and check inventory,
then disconnect with both modes active. The automated run below covers a subset of those checks.

## Real Monolith check

```powershell
node harness/crowd.mjs --game D:/Disposable/Game --disposable --output powers.json --powers --npc-walk --peers 1 --seconds 6 --baseline-seconds 2
```

The `--powers` probe uses an isolated loopback server. It temporarily instruments an unshared copy of the playtest script. It simulates Jump in the flight input reader, after exercising the original binding, and restores the script on teardown. Do not use a personal game or an active server installation.

The DX11 client reported 1.0 health before and after a direct 0.25 fire wound while God mode was active. The harness then bypassed the hit callback by setting health to 0.92. Health returned to 1.0. The Lua regression starts protection at 0.39, checks that it preserves healing to 0.52 and verifies that losses resume after disabling it. The server observed a 0.666 m ascent. After disabling flight the client received two medkits (four uses), one AK-74 and a box of 15 matching 5.45x39 rounds. The final command disabled God mode. In the same run the walking replica had zero paused frames in 896 measured frames. An independent owner CLI test exercises the TCP bridge, mismatched and repeated acknowledgements and restoring obstruction checks after flight. The desktop control panel was rendered offscreen with a sample roster and a live server status check.

This evidence covers one real client. Collision at different obstacles, game focus, internet timing, and every individual item remain unverified. Disabling flight over clear ground is safest. Modes are temporary, and test grants are native objects in the running game. They do not constitute durable inventory credits. A game acknowledgement is a report from that client, not independent proof of inventory state.
