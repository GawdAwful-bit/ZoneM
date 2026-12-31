# Windows owner dashboard

The Windows server ZIP includes the dashboard and its configuration. To build it separately, build on Windows with Node.js 24 and the Framework64 `v4.0.30319` C# compiler. Send the output to an existing staging folder.

```powershell
node dedicated/build-overlay.mjs C:/Test/OverlayStage
```

Place `AdminOverlay.exe` and `AdminOverlay.cfg` next to the dedicated package's `node.exe`, `admin.mjs`, and `server.cfg`. Set `localAdmin=true` and start the server normally. Run the dashboard as the Windows account that owns the server folder. Keep the package and its `.admin` directory private under the owner's NTFS permissions. The dashboard inherits the existing [owner CLI permissions](admin.md#permissions).

From the dedicated package folder, launch it in the notification area without opening the dashboard.

```powershell
Start-Process -FilePath .\AdminOverlay.exe -WindowStyle Hidden
```

Release **F8** while `AnomalyDX11` or the dashboard has focus to toggle it. Set `hotkey=F1` through `hotkey=F24` in `AdminOverlay.cfg` and restart the dashboard to change it. The dashboard checks only the selected key during eligible foreground focus. The game can also receive the key, so select a function key unused by your game bindings. Press **Esc** to dismiss the dashboard and return focus to the game when available. Minimize or close the window to return to the tray. Double-click the tray icon to open it on the desktop. Use **Exit overlay** in its tray menu to quit.

To give the native in-game UI priority, put the absolute path of the local `Game` directory in `AdminOverlay.cfg`, then restart the dashboard. Use the directory containing `bin` and `appdata`.

```ini
hotkey=F8
gameFolder=C:\ZoneM\Game
```

With `gameFolder` configured, the dashboard starts the adjacent `node.exe owner-ui.mjs` hidden from the server folder. The helper reads the config itself. While the dashboard is hidden, a fresh `active` line from that child suppresses desktop hotkey activation for up to two seconds. An `idle` line, helper exit, or heartbeat expiration returns the hotkey to the desktop dashboard. The tray remains available, and F8 can still dismiss an open dashboard. On overlay exit, the dashboard closes its private stdin pipe and stops only the helper it started if it needs to terminate it. Leave `gameFolder` absent to use the desktop hotkey without a helper.

## Server actions

- **Refresh** reads the local admin endpoint. The dashboard refreshes while visible and while tracking an accepted stop or restart.
- **Ban** and **Unban** require the case-sensitive player ID and confirmation. Enter 1–40 ASCII letters, digits, underscores or hyphens.
- **Stop** and **Restart** require confirmation. An accepted receipt means the server dispatched the action. The dashboard then looks for the stopped status or a newly started server in the ready state. The server audit holds the final action record.

With `operatorReports=true`, fresh `health.json` data can show the aggregate player count and capacity. The health report contains no player roster. The dashboard does not scrape logs for player IDs or show raw CLI output.

## Playtest controls

Use the current server and launcher on both PCs. Choose **God mode** for damage protection. **Noclip** uses movement bindings, Jump to rise and Crouch to descend. Turn it off close to clear ground. Modes reset between sessions. Choose among [160 stock items](admin-items.md). Quantity counts objects, including whole ammo boxes. Treat grants as temporary playtest gear.

Type part of a name or ID in **Find an online player** and select a matching player to see their God mode and Noclip state and latest result. Search ignores case and shows the match count. Selecting a roster entry also fills the moderation ID field. You can still type an offline ID for **Ban** or **Unban**. While the panel is open, it reads `.admin/players.json` every second. Missing, malformed or stale rosters disable the playtest controls, as do players marked unsupported. The dashboard rechecks the player immediately before dispatch. A selection stays on its exact ID while it still matches. If it drops out of the list, choose another player explicitly.

**God mode** and **Noclip** request the opposite of the displayed state. To grant an item, search its human name or section ID, select it from the filtered dropdown, set the quantity from 1 to 10, and choose **Give item**. The search shows the match count or an explicit empty state. Changing a query never picks a replacement item. The catalog is read from `admin-items.json` next to the overlay and loaded on open and **Refresh**. It is a JSON object mapping lowercase stock section IDs to display names. A missing or empty catalog disables item grants. These three controls send their requests directly. The moderation and lifecycle confirmation prompts still apply.

```text
god ID on|off
noclip ID on|off
give ID SECTION COUNT
```

The CLI receipt `outcome=completed` with `code=queued` means the request entered the server queue. The overlay leaves the displayed toggle values tied to the roster and shows the player's latest reported result separately. The backend supplies `.admin/players.json` with an `updatedAt` Unix millisecond timestamp and `players` entries containing `id`, `name`, `god`, `noclip`, `supported`, and `result`. The overlay accepts snapshots up to three seconds old and tolerates one second of future clock skew. Use short operator-facing messages in `result`.

## Integration decisions

- Vanilla X-Ray PvP and the pinned Monolith match client open `CUIMpAdminMenu` from `game_cl_mp.cpp::kSHOW_ADMIN_MENU` and check the in-match administrator flag. `console_commands_mp.cpp::CCC_RadminCmd` sends network admin messages. This dashboard keeps the in-game shortcut and moderation workflow and delegates authority to ZoneM's local owner CLI.
- xrRazom's `xrr_menu.script` calls `EndSession` through its in-game session owner. `xrr_link.cpp` handles connection cleanup through Steam networking. ZoneM keeps lifecycle ownership in its dedicated server. The dashboard submits fixed owner commands without opening a network listener, injecting into Anomaly, intercepting graphics, or installing input hooks.
- Vanilla `CCC_ListPlayers` supplies session IDs for moderation and can print addresses. The dashboard uses the local roster's validated player IDs and limited display fields. Vanilla and Monolith `g_god` act on local actor flags, and vanilla's `CCC_NoClip` implementation is commented out. The dashboard delegates player-targeted toggles to the existing ZoneM CLI contract.
- xrRazom exposes roster data through `xrr_net_script.cpp::GetPeerCount` and verifies a recipient and source-owned native item in `xrr_net_rpc.cpp::host_give_item` before completing a peer transfer. Its `AF_GODMODE_RT` is temporary protection during world entry. ZoneM keeps target selection, request scheduling and application evidence distinct. The overlay leaves actor mutation and grants to the dedicated service.
- Vanilla `CCC_ListPlayers` substring-filters a formatted session line. The dashboard filters its approved roster fields by name or ID and keeps commands tied to exact IDs. xrRazom's `xrr_menu.script::ShowFactionUI` checks live session state before showing the peer menu and refreshes its cached name. The overlay gives the native UI priority through a short-lived helper heartbeat and reverts when live evidence stops. Neither reference supplies a desktop helper protocol.

`node --test test/admin-overlay.test.mjs` builds the GUI executable and checks filtering, fixed CLI invocation, roster freshness, and queued receipts. A dummy helper tests heartbeat handling and private-stdin shutdown. An earlier dashboard check rendered Ready offscreen from a running private server and started the tray process. The [live game probe](playtest-powers.md) covers both modes and three grant types. The new search controls and native/desktop focus handoff still need an interactive check. Use a windowed or borderless Anomaly session. A separate desktop window may sit behind exclusive fullscreen.
