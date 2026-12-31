# In-game owner controls

The Windows admin overlay can hand its playtest controls to a locally running ZoneM client. Enable `localAdmin=true` on the dedicated server. In the server folder, set `gameFolder` in `AdminOverlay.cfg` to the full path of the Game folder the ZoneM launcher uses to join this server. Restart `AdminOverlay.exe` after editing the config. The default key is F8. Choose F1 through F24 to change it.

```ini
gameFolder=E:\ZoneM Install\Game
hotkey=F8
```

Use one overlay helper per Game folder. Keep both the server folder and `Game/appdata/zonem` in directories controlled by the server owner and trusted local users. Anyone who can write the active game's command file can request these playtest actions. The heartbeat token identifies a launch session. The OS permissions on the two directories control who can submit requests. [Local admin permissions](admin.md#permissions)

The helper goes active while a launcher heartbeat, connected client markers, and a fresh server roster are available. A queued result means the local admin controller accepted the action for delivery. Check the in-game state or the owner roster for the game's result. A missing item catalog leaves the item list empty. Item grants require an exact catalog entry and a responding session that supports playtest commands.

## Local bridge protocol

`AdminOverlay.exe` starts the bundled Node runtime with `owner-ui.mjs` from the server folder and keeps its redirected standard input open. The helper emits `active` or `idle` followed by LF every 500 ms and exits when stdin closes. It reads its configuration once at startup. Without a valid `gameFolder`, it emits `idle`.

The launcher writes `Game/appdata/zonem/ui-ready.txt` as 32 lowercase hexadecimal characters followed by LF and refreshes its last-write time every 500 ms. The helper requires the heartbeat to be at most three seconds old, `replica.txt` to contain exactly `client`, and `link.txt` to contain exactly `online`. The adjacent `.admin/players.json` must have a last-write time and `updatedAt` timestamp within the same three-second window.

While active, the helper atomically replaces `ui-state.txt` every 500 ms. The file is limited to 128 KiB and ends with `END` and an LF. Booleans use `0` or `1`, player names are converted to single ASCII words, and item labels are UTF-8 display text on one line with a 96-byte limit.

```text
ZMUI1 TOKEN REV HOTKEYNUM ACK STATUS
p ID GOD NOCLIP SUPPORTED NAME
i SECTION Human readable name
END
```

The client writes one LF-terminated command per `ui-command.txt` update. Wait for the matching `ACK` to reach its terminal status before submitting another command.

```text
ZMUI1 TOKEN SEQ ACTION ID VALUE COUNT
```

`SEQ` is a positive, increasing JavaScript safe integer within the launcher session. `god` and `noclip` take `on` or `off` with count `0`. `give` takes a listed `SECTION` and count `1` through `10`. Every action requires a current roster target with `SUPPORTED=1`. At most one request is in flight, with at least one second between dispatches. `ACK` is `0` in a new session. `STATUS` is `idle`, `pending`, `queued`, or `failed`. `REV` increases every time the helper publishes and lets the reader detect a stopped writer.

The helper records the sequence in the state file before dispatch. It restores the sequence on restart when that file belongs to the same launch session. A prior `pending` status becomes `failed` without a retry, so check the game before retrying a grant. It ignores commands older than three seconds and commands already present when the helper starts or resumes service. The last snapshot remains on disk while the helper is idle. Use the heartbeat and revision together to detect stale state.

## Why the bridge is local

- Vanilla PvP's debug console changes local actor flags. Its deathmatch item purchase event is scoped to the sending client and handled by the server. ZoneM uses an authenticated server roster and the existing owner inbox for the three fixed operations. [Vanilla console commands](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/console_commands.cpp#L1976-L1984), [deathmatch event handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_deathmatch_process_event.cpp#L20-L27)
- xrRazom also gates local debug flags and uses typed intents and host item facts across its peer connection. The pinned Monolith build retains the console gates. ZoneM's overlay exchanges fixed local records and leaves delivery and acknowledgment to the existing playtest path. [xrRazom message table](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_msg_table.h#L183-L191), [Monolith console commands](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/console_commands.cpp#L2926-L2945)

## Live dialog check

```powershell
node harness/crowd.mjs --game D:/Disposable/Game --disposable --output menu.json --owner-menu --peers 1 --seconds 2 --baseline-seconds 2
```

Use a separate game with all six client scripts. The probe creates a temporary owner controller beside the test mailbox, pairs it with a real local bridge and a loopback server, and appends temporary automation to the menu script. The Monolith DX11 test opened the F8 dialog, rendered both lists in game, filtered the player by a partial name and the item list down to an AK-74N, requested God mode, verified the server's updated roster and received exactly one AK-74 in the native inventory. Escape released the dialog. The run saved two screenshots in the test game's screenshot folder.

The probe invokes the dialog's key and action handlers and sets native field text. Physical mouse clicks, keyboard input and focus switching during internet play remain manual checks. The helper is limited to playtest powers. Use the tray for moderation and lifecycle actions. The player bridge only issues the local UI heartbeat for loopback connections.

## Returning players and readiness

The F8 roster marks a connected player **not ready** until the server accepts a native scene, or during a map transfer. An unsupported client and a missing catalog can also leave controls unavailable. An unavailable player cannot receive a queued command. The menu refreshes the selected row automatically.

CoP uses `game_sv_Deathmatch::OnPlayerReady` for match readiness. xrRazom's `CXrrPeerAvatar` reads the peer inventory for held equipment. Neither signal confirms restoration of a persistent Anomaly loadout. Monolith exposes `CScriptGameObject::SetCondition` and `CWeapon::SetAmmoElapsed`. Stock Anomaly's `itms_manager.new_game_equippment` can overwrite those values about four seconds after startup. ZoneM now waits for the stock `start_equippment_handled` info portion before applying the server snapshot.

In 0.6.4 a blocked restore gets ten seconds from the first local scene. The client then resumes scene updates with a warning and stops attempting the incomplete restore for that game process. Unverified PM state stays unacknowledged. Missing medical observations stay absent. Rejoin before using affected gear. The local `Game/appdata/zonem/sync-status.txt` records the stage and `sync-error.txt` records the first native exception if any. Closing the game and joining again starts a new attempt.

The live dialog check seeds a returning character and withholds test mode until after the initial join. Add `--busy-pm` to force a permanently busy pistol in the disposable client. Both DX11 runs confirmed God mode and one rifle. The normal run kept the saved condition after startup. The blocked run left the pistol unconfirmed while the dialog and scene resumed. This reproduces a failure mode. The original affected build did not record which check stalled.

A live 0.6.4 session reported a missing PM, then restored it on a fresh join. The next client build names the missing pistol or failed equipment category directly in the existing HUD. CoP `game_cl_mp.cpp` uses single-instance custom statics, xrRazom `xrr_net_rpc.cpp` uses a custom static for save feedback, and Monolith `UIGameCustom_script.cpp` exposes that same method. The [HUD test](../test/stock-sync.test.mjs) checks the notice clears after successful restoration and verifies that a blocked pistol remains unconfirmed.
