# Protocol v1

The server accepts newline-delimited JSON over TCP, with TLS required outside loopback. Use UTF-8, one object per line. Incoming lines are limited to 4,096 JavaScript string units. The join deadline is five seconds and a joined client should send a valid message every 15 seconds or sooner. A session can burst 80 units and recovers 40 units per second. Gameplay commands cost five, scene reports cost two and other messages cost one. The server skips state frames when a socket has outstanding backpressure.

## Server browser

Send `{"type":"status","v":1}` as the first line on a separate connection. The server replies once with `type`, `v`, display `name`, `online`, `maxPlayers` and `enabled` module names, then closes. This query uses no credentials and does not join a session. The dedicated server adds `build`, `map` and a versioned content manifest with Anomaly and Monolith versions, the static geometry flag, module API and enabled schemas. With profile logins enabled it also returns `profiles: true`, the boolean `password` flag, and the display strings `description`, `region`, `tags` and `mods`.

Public discovery uses the directory's HTTPS `GET /v1/servers`. Opted-in game servers advertise their TCP endpoint, TLS certificate, compatibility, population and display fields. The directory reports the password requirement as a boolean. An unlisted server can still answer a direct `status` query. Game authentication takes place on a separate connection to the game server. [Directory protocol](master.md)

## Dedicated Cordon playtest

The launcher sends a separate authenticated `check` with the matching `build` before starting the game. A `ready` reply allows startup without holding a slot. The real `join` checks capacity and credentials again and requires `l01_escape`. The launcher includes a per-launch random `run` value with `join`. The server assigns one of two tested floor positions in its `welcome.spawn` field, regardless of the supplied coordinates. Additional players would reuse those positions.

If the same authenticated player ID reconnects with the same run value within two minutes, the server restores its last accepted pose from memory. With persistence enabled, a different run or a server restart restores the last accepted position from SQLite. The server checkpoints changed poses every two seconds and on orderly departure and shutdown. Over-budget movement produces a `correction` with the last accepted pose. The bridge waits for Lua to acknowledge placement before sending further movement. The client still owns local collision, AI, inventory and combat. The build identifier checks compatibility and is not proof of the client's integrity.

## Authentication

Both `check` and `join` carry `type`, `v: 1` and `id`. With an invite, send its configured player ID and 64-character lowercase hex `token`. With a launcher profile, connect over TLS and send these fields alongside the normal check or join fields.

| Field | Profile value |
| --- | --- |
| `id` | `zm_` followed by the first 32 lowercase hex digits of SHA-256 over the DER public key |
| `name` | Display name of 2–24 ASCII letters, digits, underscores or hyphens |
| `publicKey` | Base64 Ed25519 public key in SPKI DER format |
| `signature` | Base64 Ed25519 signature for this TLS connection and request |
| `password` | Shared server password when required for profile login |

Construct the signature input by concatenating 32 bytes from the TLS exporter (label `EXPORTER-ZoneM-profile-v1`, no context argument) and the UTF-8 encoding of `JSON.stringify([type, v, build, id, name, run])`. An omitted `run`, as in the launcher's `check`, occupies a JSON `null` slot. Sign each connection separately. The private key stays in the player profile.

The server chooses profile authentication when `publicKey` is present. It rejects disabled profiles, signatures or IDs that fail validation, and collisions with invite account IDs with `AUTH`. Missing or incorrect passwords on a password-protected profile server return `PASSWORD`. Invite authentication uses its token independently of the profile password. A successful authentication can still return `ALREADY_ONLINE` or `FULL`.

The public key identifies the player across renames and servers. A player who changes keys receives a new ID. Each server keeps its own gameplay database. Display names can change without changing the character ID. Revoking an account blocks admission and disconnects an active session.

## World state on the host simulation branch

A dedicated welcome includes `worldId`, optional `characterId`, and a `restored` flag. Movement frames accept a three-bit `flags` value for crouching, outfit present and firearm drawn. These are cosmetic hints. A delta row may append a display name or null followed by the flags value. Clients map those hints to local assets.

The `clock` message carries minutes since midnight and one of four local weather presets. A persisted epoch advances the clock at six game seconds per real second even with zero connected players. Local effects can temporarily override weather. Time reconciliation uses the engine's forward-only minute adjustment, so clients can drift after sleep or fast travel.

A `scene` report contains a native player health, weapon and ammo sample and up to six sequenced actions. The server acknowledges processed actions, returns nearby player and NPC observations, and resolves the first eligible claim on each session drop. A report references the existing accepted pose on the active map. The server checks drop distance, observed reserve loss, pickup proximity and optional static geometry. A dropped item belongs to this connection and disappears from other games on departure.

The [host simulation](simulation.md) is the sole source of NPC and mutant snapshots. A player that includes nonempty NPC observations receives no acknowledgement for that frame. Player shots include an origin and direction. The server selects the closest eligible hit using host positions and requests a native hit on the private worker. Loot requests identify only the corpse. Only the host may choose and release the inventory object. A separate process feeds the server through a local directory, never the player port.

When two map workers are configured, the welcome includes `levels` with `l01_escape` and `l02_garbage`. After the engine changes maps, the bridge sends `{type:"travel",level}` on the same authenticated connection. The server checks proximity to an allowed crossing, waits for the destination worker and sends `{type:"zone",accepted,spawn}`. The server chooses the position. The bridge keeps the connection alive with pings, discards stale scene actions and waits for the full destination snapshot before decoding deltas. A refused transfer uses the last accepted source pose. Cordon-only servers enforce the original admission rule.

Downed players stop moving on the server. A nearby teammate can request revival. A player can recover alone after 20 seconds. A short same-run reconnect keeps the original deadline. Restarting the host resets this session state. Only character identity, accepted pose and world clock persist across a host restart for the base playtest.

## Development server joining and movement

```json
{"type":"join","v":1,"id":"stalker","token":"<64 lowercase hex characters>","level":"l01_escape","x":0,"y":0,"z":0,"delta":true}
{"type":"move","seq":1,"x":0.1,"y":0,"z":0}
{"type":"ping"}
```

Wait for `welcome` before sending movement. The server allows one active session per authenticated ID. The development server accepts the client-supplied starting pose. Reconnect to switch levels. Coordinates are finite, within ±100,000. Join and move may include `yaw`, a finite angle in radians within ±π (with a 0.000001 rounding tolerance). An omitted move yaw preserves the previous yaw. An omitted join yaw leaves it unspecified. Invalid yaw returns `INVALID_YAW`. The movement budget starts at 2 metres, refills at 8 m/s, and caps at 16 metres. A move must have a positive, strictly increasing safe integer sequence. Rejections return `error` with a code and leave the last accepted pose unchanged. A ping returns `pong`.

At a target 20 Hz, a `state` includes `tick`, last accepted `ack`, and `players` with id, level and xyz. Each viewer gets self and up to 47 closest peers within 150 metres on the same level. The server tests 3D distance after a 2D spatial lookup.

Full state poses include `yaw` when available and `name` for profile players. With `delta:true`, the first frame and a refresh every 40 ticks carry full state. Between refreshes a `delta` carries `tick`, `ack`, `changed` tuples and `removed` IDs. Each changed tuple is `[id,x,y,z]`, `[id,x,y,z,yaw]` or `[id,x,y,z,yaw,name]`. A named player with no yaw uses zero in the tuple's yaw slot. Apply removes and upserts in TCP order and reset the view on full state. Use IDs as keys because names and ordering can change.

## Optional gameplay

```json
{"type":"command","request":"unique-17","action":"missions.post","args":{"description":"Scout the tunnel","reward":100}}
```

The server returns a `result` with the same request and either `data` or `code`. Use a new request ID for each mutation. Retrying the same successful mutation with the same ID and serialized arguments returns the saved receipt. Conflicting reuse returns `REQUEST_CONFLICT`. Queries are live. Idempotency and state share a SQLite transaction. The database retains receipts indefinitely. Back up the database with its WAL using SQLite-aware tooling.

## Remote test deployment

For the dedicated package, set the TLS paths and choose invite-only, unlisted or public operation in `server.cfg`. Use a certificate valid for the address players use to connect. [Dedicated configuration](dedicated.md)

For the development CLI, set the bind address in `host` and configure PEM paths with `cert` and `key` in the server JSON. Set the client `host` to the game address and `secure` to true. For a private CA, set the client's `ca` to its local PEM path. Paths resolve from the current working directory. The development CLI uses pre-provisioned invite accounts.
