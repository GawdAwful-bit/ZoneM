# Protocol v1

The server accepts newline-delimited JSON over TCP, with TLS required outside loopback. Use UTF-8, one object per line. Incoming lines are limited to 4,096 JavaScript string units. The join deadline is five seconds and a joined client should send a valid message every 15 seconds or sooner. A session can burst 80 units and recovers 40 units per second. Gameplay commands cost five and other messages cost one. The server skips state frames when a socket has outstanding backpressure.

## Server browser

Send `{"type":"status","v":1}` as the first line on a separate connection. The server replies once with `type`, `v`, display `name`, `online`, `maxPlayers` and `enabled` module names, then closes. This operation does not join a session or send an invite token. Use a public display name and keep private data out of it.

## Dedicated Cordon playtest

The portable server advertises `build` and `map` in status. The launcher sends a separate authenticated `check` using the join credentials and matching build. A `ready` reply allows startup without holding a slot. The real join checks capacity and credentials again, requires `l01_escape`, and includes a per-launch random `run` value. The server assigns one of two tested floor positions in its `welcome.spawn` field, regardless of the supplied coordinates. Additional players would reuse those positions.

If the same authenticated account reconnects with the same run value within two minutes, the server restores its last accepted pose from memory. After restart it assigns a fresh spawn. Over-budget movement produces a `correction` with the last accepted pose. The bridge waits for Lua to acknowledge placement before sending further movement. The client still owns local collision, AI, inventory and combat. The build identifier checks compatibility and is not proof of the client's integrity.

## Development server joining and movement

```json
{"type":"join","v":1,"id":"stalker","token":"<64 lowercase hex characters>","level":"l01_escape","x":0,"y":0,"z":0,"delta":true}
{"type":"move","seq":1,"x":0.1,"y":0,"z":0}
{"type":"ping"}
```

Wait for `welcome` before sending movement. The server allows one active session per configured ID. The starting pose is client-supplied. Reconnect to switch levels. Coordinates are finite, within ±100,000. Join and move may include `yaw`, a finite angle in radians within ±π (with a 0.000001 rounding tolerance). An omitted move yaw preserves the previous yaw; an omitted join yaw leaves it unspecified. Invalid yaw returns `INVALID_YAW`. The movement budget starts at 2 metres, refills at 8 m/s, and caps at 16 metres. A move must have a positive, strictly increasing safe integer sequence. Rejections return `error` with a code and leave the last accepted pose unchanged. A ping returns `pong`.

At a target 20 Hz, a `state` includes `tick`, last accepted `ack`, and `players` with id, level and xyz. Each viewer gets self and up to 47 closest peers within 150 metres on the same level. The server tests 3D distance after a 2D spatial lookup.

Full state poses include `yaw` when supplied. With `delta:true`, the first frame and a refresh every 40 ticks carry full state. Between refreshes a `delta` carries tick, ack, `changed` tuples of [id,x,y,z] or [id,x,y,z,yaw] and `removed` IDs. Apply removes and upserts to the last delivered view. Reset completely on full state. TCP ordering is required. Clients must use IDs, since order can change.

## Optional gameplay

```json
{"type":"command","request":"unique-17","action":"missions.post","args":{"description":"Scout the tunnel","reward":100}}
```

The server returns a `result` with the same request and either `data` or `code`. Use a new request ID for each mutation. Retrying the same successful mutation with the same ID and serialized arguments returns the saved receipt. Conflicting reuse returns `REQUEST_CONFLICT`. Queries are live. Idempotency and state share a SQLite transaction. The database retains receipts indefinitely. Back up the database with its WAL using SQLite-aware tooling.

## Remote test deployment

Use a server TLS certificate valid for the host testers will connect to. Set `host` to the bind address and `cert` and `key` to PEM file paths in the server JSON. Set `host` to the DNS name and `secure` to true in individual client files. For a private CA set `ca` to its local PEM path. Keep keys and tokens out of source control. Paths resolve from the current working directory. Development uses pre-provisioned accounts. There is no account recovery, moderation service or protection against a dishonest client rejoining with a new position. Keep the service on an isolated network during development.
