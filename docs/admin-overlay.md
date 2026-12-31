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

## Server actions

- **Refresh** reads the local admin endpoint. The dashboard refreshes while visible and while tracking an accepted stop or restart.
- **Ban** and **Unban** require the case-sensitive player ID and confirmation. Enter 1–40 ASCII letters, digits, underscores or hyphens.
- **Stop** and **Restart** require confirmation. An accepted receipt means the server dispatched the action. The dashboard then looks for the stopped status or a newly started server in the ready state. The server audit holds the final action record.

With `operatorReports=true`, fresh `health.json` data can show the aggregate player count and capacity. The health report contains no player roster. The dashboard does not scrape logs for player IDs or show raw CLI output.

## Integration decisions

- Vanilla X-Ray PvP and the pinned Monolith match client open `CUIMpAdminMenu` from `game_cl_mp.cpp::kSHOW_ADMIN_MENU` and checks the in-match administrator flag. `console_commands_mp.cpp::CCC_RadminCmd` sends network admin messages. This dashboard keeps the in-game shortcut and moderation workflow and delegates authority to ZoneM's local owner CLI.
- xrRazom's `xrr_menu.script` calls `EndSession` through its in-game session owner. `xrr_link.cpp` handles connection cleanup through Steam networking. ZoneM keeps lifecycle ownership in its dedicated server. The dashboard submits fixed owner commands without opening a network listener, injecting into Anomaly, intercepting graphics, or installing input hooks.

`node --test test/admin-overlay.test.mjs` builds the GUI executable and checks configuration, key-release handling, fixed CLI invocation, redacted errors and health parsing with a dummy CLI. An offscreen rendering check displayed Ready from the running private server through the same CLI. The tray process started successfully. Game focus and toggling over fullscreen still need an interactive check. Use a windowed or borderless Anomaly session. A separate desktop window may sit behind exclusive fullscreen.
