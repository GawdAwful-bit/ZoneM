# Windows dedicated server

This development package runs without Anomaly or a separate Node installation. Extract the whole ZIP into its own writable directory. Edit `server.cfg` and start `start.bat`. Press Ctrl+C to stop. The default address is local to this computer.

On the first local start, the server generates a random account in `accounts.json` and a matching `invites/player-stalker.json`. Drop that invite onto the [launcher](launcher.md) to add the server. **Keep both files private.** An invite grants access as its player. Never redistribute a server folder after running it.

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

Remote hosting requires both TLS paths and preconfigured accounts. See the [protocol](protocol.md). The launcher expects a trusted certificate for the invite hostname. Use a separate 32-byte random token per account, encoded as 64 lowercase hexadecimal characters. The local starter invite is generated once. It does not track later address or port edits. Remote provisioning, automatic backups and map management are still in development.

## Build a clean archive

Use Windows x64 with PowerShell 7, Node.js 24 and the matching Node distribution LICENSE file. Run from the repository root.

```powershell
./dedicated/build.ps1 -NodeLicense C:/build/node/LICENSE
```

Each build creates a new directory under `artifacts/` and writes `artifacts/ZoneM-server-win-x64.zip`. It includes the runtime, its license, server code, built-in modules, default configuration and startup script. It never reads the running server's data or credentials.
