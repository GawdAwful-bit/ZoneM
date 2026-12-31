# ZoneM

[Core roadmap](ROADMAP.md) · [Windows launcher](docs/launcher.md) · [Dedicated server](docs/dedicated.md) · [Two-client game tests](docs/pair-setup.md)

An experimental headless multiplayer server and mod framework for S.T.A.L.K.E.R. Anomaly. The server runs without a renderer, game files, or a player hosting a world. An Anomaly Lua addon and local Node process exchange actor positions with it.

**Development** · [Host-owned Anomaly simulation](docs/simulation.md) supports Cordon and optional [Garbage travel](docs/simulation.md#cordon-and-garbage) with one game process per active map on the server PC. Development clients require a matching host. The published playtest below runs the earlier protocol.

**[Cordon multiplayer playtest for Windows x64](docs/playtest.md)** · [Download the prerelease](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.5.0-playtest.1)

The launcher includes the [official directory](docs/master.md). Drop an Anomaly 1.5.3 executable or the official full archive onto the launcher. Set a display name and select **Internet**, or use **Private** for a personal invite. Servers are invite-only by default. Public hosts can enable listing in [server.cfg](docs/dedicated.md).

Anomaly populates Cordon through its normal simulation. ZoneM shares movement, time, weather, player health, PM pistol shots and dropped 9×18 FMJ ammunition. Nearby named NPCs such as Wolf and Fanatic share movement corrections and nonlethal damage. Random squads, mutants, NPC deaths, most inventory, camps, stashes and quests still run separately on each PC. Use disposable characters and stay in Cordon. [How to revive a teammate and share ammo](docs/playtest.md#playing-together)

## Development server and tests

The commands below target the general development protocol, which accepts a client-supplied starting level. Use the [packaged dedicated server](docs/dedicated.md) for launcher sessions.

Use Node.js 24. The server uses built-in modules. A development dependency runs Lua 5.1 callback tests without the game.

```sh
npm ci --ignore-scripts
npm test
npm run load -- --players 256 --seconds 15 --scenario hotspot
npm run init -- stalker scout
npm start
```

The load test launches its own temporary server. Initialization creates a local configuration and a separate credential file per player in the ignored `runtime/` directory. It refuses to overwrite an existing configuration. The regular server listens on `127.0.0.1:25370` and persists gameplay state in `runtime/zonem.sqlite`. Keep the server file private. Give each tester only their own player file. See [protocol and hosting](docs/protocol.md) for TLS and remote setup.

## Connect a game

1. Use Anomaly 1.5.3 with [Monolith MT 2026.12.26](https://github.com/themrdemonized/xray-monolith/releases/tag/2026.12.26). Install both [addon scripts](client/gamedata/scripts) under `gamedata/scripts/`. Stock Anomaly supports HUD presence only.
2. From this repo, run `npm run client -- "E:/Games/Anomaly/appdata/zonem" runtime/player-stalker.json` with the actual local path. Launch Anomaly and load a game.
3. Connect a second instance with a distinct player file and its own appdata. Nearby peers are exposed through `zonem.peers`. See [addon behavior](docs/addon.md).

Use [the paired harness](docs/pair-setup.md) for two live game processes with one temporary server. The [single-client test](docs/game.md) uses a synthetic observer.

## Build a server

The default configuration enables zero gameplay modules. For the roleplay preset set `"enabled": ["housing", "businesses", "missions"]` in `runtime/server.json` and restart. During play, enter one JSON command per line in the bridge terminal.

```json
{"action":"housing.buy","args":{"propertyId":"cabin-1"}}
{"action":"businesses.buy","args":{"businessId":"shop-1"}}
{"action":"missions.post","args":{"description":"Scout the tunnel","reward":100}}
```

These are server records and credits. Physical doors, inventories and PDA interactions still need game bindings. [Module API](docs/modules.md) covers escrow, trading, and how to register a custom module.

## Engineering notes

- [Load harness and measurements](docs/load.md)
- [Native X-Ray networking review](docs/engine.md)
- [Protocol, limits, and deployment](docs/protocol.md)
- [Unattended game testing](docs/game.md)

ZoneM is an independent project. Obtain [Anomaly](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153) separately. No game data, upstream engine code, saves, private credentials, or xrRazom assets are distributed here.
