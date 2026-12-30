# ZoneM

[Core roadmap and current milestones](ROADMAP.md) · [Automated game tests](docs/game.md)

An experimental headless multiplayer server and mod framework for S.T.A.L.K.E.R. Anomaly. The server runs without a renderer, game files, or a player hosting a world. An Anomaly Lua addon and local Node process exchange actor positions with it.

**Early prototype.** The server models player presence, nearby positions, and optional persistent gameplay commands. Each game still simulates its own world. Remote actors, combat, AI, inventory, shared quests, collision and PDA screens are future work. The server trusts the initial position and level on join. Use a private test group.

## Run locally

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

1. Use a clean Anomaly 1.5.3 test install. Install [the addon](client/gamedata/scripts/zonem.script) under `gamedata/scripts/`.
2. From this repo, run `npm run client -- "E:/Games/Anomaly/appdata/zonem" runtime/player-stalker.json` with the actual local path. Launch Anomaly and load a game.
3. Connect a second instance with a distinct player file and its own appdata. Nearby peers are exposed through `zonem.peers`. See [addon behavior](docs/addon.md).

Use [the unattended game harness](docs/game.md) on a separate install without an existing bridge. It starts a temporary server and synthetic peer and checks the round trip.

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
