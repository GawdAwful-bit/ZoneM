# ZoneM

[Core roadmap](ROADMAP.md) · [Windows launcher](docs/launcher.md) · [Dedicated server](docs/dedicated.md) · [Two-client game tests](docs/pair-setup.md)

ZoneM is an experimental multiplayer server and mod framework for S.T.A.L.K.E.R. Anomaly. The network service runs headlessly. Shared NPCs and mutants require a separate Anomaly game process per active map on the server PC. Those workers still need Windows and DX11. Nobody has to host from a player character.

**[Windows x64 playtest guide](docs/playtest.md)** · [Download ZoneM 0.6.5](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.5-playtest.1)

Use matching clients and server. In an installed 0.3 or newer launcher, close Anomaly and choose **Refresh** then **Update**. For a fresh installation, extract the launcher ZIP and drop a clean Anomaly 1.5.3 executable or complete official archive onto the launcher. Import your own invite in **Private**, or select a listed game under **Internet**. Servers are private by default.

Hosts can enable [shared simulation](docs/setup-worker.md), [Garbage travel](docs/simulation.md#cordon-and-garbage) and NPC attacks. The server tracks supported player state and checkpoints native worlds. Try PM firing and reloads, [targeted first aid](docs/playtest.md#playing-together) and [contested stock loot](docs/loot.md). Use disposable characters. Shared inventory is partial and independent map workers cannot yet migrate a whole squad. Quests, camps and player stashes remain incomplete. See the [release evidence and limitations](docs/releases.md).

The [core roadmap](ROADMAP.md#release-scope) distinguishes the signed Windows playtest from later development work. The experiments on `main` require their own matched builds and disposable worlds.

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
