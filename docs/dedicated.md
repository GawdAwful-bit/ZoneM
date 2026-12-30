# Windows dedicated server

This development package runs without Anomaly or a separate Node installation. Extract the whole ZIP into a writable folder under your Windows account.

## Set up a private playtest

1. If the server is running, stop it with Ctrl+C. Double-click `setup.bat`.
2. Enter a display name, the IP address or DNS name players can reach, a comma-separated list of player IDs, and the TCP port. For LAN play, use the server PC's LAN address. On a VPN, use its VPN address or VPN DNS name. For TCP port forwarding, enter the public IP or DNS name and forward the same TCP port to the server PC. Any required firewall permission or forwarding is configured separately.
3. Double-click `start.bat`. Give each remote player only their own `playtest-*/invites/player-<id>.json`. On the server PC, use the matching invite under `playtest-*/invites/local/`, which connects through `127.0.0.1` even if the router cannot loop back a public connection. Players drop their invite onto the launcher. [Launcher instructions](launcher.md)

Each invite grants access as its player and carries the per-server TLS certificate. The launcher uses that certificate for the connection. Setup uses the advertised address and `127.0.0.1` as certificate names and makes no changes to the Windows trust store. Keep the server folder, account files, private key and other players' invites private.

Setup can upgrade the default loopback configuration, including one that has already created its starter account. It keeps existing accounts, world and log paths, and the original account and invite files. A copy of the old configuration is written to `playtest-*/server.cfg.previous`. Use the newly generated invites after setup. To provision another server or change the advertised address after provisioning, use a fresh extraction.

For unattended setup from a packaged folder, use the bundled Node runtime.

```powershell
.\node.exe .\provision.mjs --name 'Tonight' --host play.example.net --players 'host,guest' --port 25370
```

Use `--directory PATH` to target another writable server folder. The default bind address is `0.0.0.0`. Use `--bind ::` for IPv4 and IPv6, or `--bind 127.0.0.1` for automated local tests. Interactive setup uses the dual-stack listener when you enter an IPv6 address.

## Optionally allow the server through Windows Firewall

For remote play, double-click `allow-port.bat` and choose **1**. Review the program, TCP port and active Windows network profiles, then type `yes` and approve the Windows administrator prompt. This adds or updates one inbound Allow rule for this folder's `node.exe` on the port in `server.cfg` (default `25370`). The rule applies to the profiles shown, including Public if it is active. Router forwarding is configured separately.

After the playtest, open `allow-port.bat`, choose **2**, type `yes` and approve the administrator prompt to remove this folder's rule. Undo before moving or deleting the server folder. If the port or active profiles change, run the helper again and review the new scope.

## Run on this PC only

To run on loopback without setting up a playtest, double-click `start.bat` in a fresh extraction. On the first start, the server creates `accounts.json` and `invites/player-stalker.json`. Drop the invite onto the launcher. Press Ctrl+C to stop the server.

## Configuration

Use one `key=value` per line. Blank lines and lines beginning with `#` are ignored. A duplicate or unknown key stops startup. Relative paths start in the server folder.

| Option | Default | Purpose |
| --- | --- | --- |
| `name` | ZoneM server | Public display name, up to 80 characters |
| `host`, `port` | 127.0.0.1, 25370 | TCP listener |
| `maxPlayers` | 256 | Admission limit, independent of measured capacity |
| `enabledModules` | empty | Optional comma-separated prototype names from `modules/` |
| `database` | data/world.sqlite | Persistent data |
| `log` | logs/server.log | Startup and shutdown records |
| `accounts` | accounts.json | Private mapping of player IDs to tokens |
| `tlsCert`, `tlsKey` | empty | PEM certificate chain and private key |

Remote hosting requires both TLS paths and preconfigured accounts. Setup generates those files and a separate 32-byte random token for each new account. Invite addresses and ports are fixed when generated. [Protocol reference](protocol.md)

## Build a clean archive

Use Windows x64 with PowerShell 7, Node.js 24 and the matching Node distribution LICENSE file. Run from the repository root.

```powershell
./dedicated/build.ps1 -NodeLicense C:/build/node/LICENSE
```

Each build creates a new directory under `artifacts/` and writes `artifacts/ZoneM-server-win-x64.zip`. It includes the runtime, its license, server code, built-in modules, default configuration, setup and startup scripts, and the optional firewall helper.
