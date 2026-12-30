# Anomaly addon

Install `client/gamedata/scripts/zonem.script` as `gamedata/scripts/zonem.script` in an Anomaly installation that loads `on_game_start` scripts through `axr_main`. The local sidecar must create the `zonem` directory under the game's `$app_data_root$` before starting the game. The addon registers the `actor_on_update` callback and polls at most every 100 ms while an actor is available. It does not open a network connection or create remote game objects.

`actor.txt` is overwritten with one newline-terminated line.

```text
ZM1 <seq> <level> <x> <y> <z> <lastCommandId> <peerCount>
```

Sequence starts at 1 and increments after each successful write. Coordinates come from the local actor, and the level comes from `level.name()`. `lastCommandId` starts at 0. The sidecar should tolerate observing an incomplete actor file while it is being written and wait for a complete valid line.

The sidecar supplies `world.txt` as a complete newline-terminated snapshot.

```text
ZM1 1 probe
alice 10 2 30
bob -4 2 17
END
```

Use decimal, nonnegative monotonically increasing command IDs up to 10000000. The verbs are `idle`, `probe`, `step`, `restore`, `screenshot`, and `quit`. Peer IDs contain only ASCII letters, digits, `_`, `-`, or `.`, and are at most 64 characters. Positions are finite numbers with absolute value at most 10000000. IDs must be unique within a snapshot, with at most 256 peers and 65536 bytes total. Publish complete files atomically where possible. Invalid or incomplete snapshots leave the last accepted peer list and command ID intact. A snapshot with the current ID can refresh peers but cannot repeat a command. Older IDs are ignored. Reset the sidecar command counter when the game starts.

The addon acknowledges `idle` and `probe` after accepting the complete snapshot and successfully writing the actor line. `step`, `restore`, `screenshot` and `quit` additionally require the file `$app_data_root$/zonem/test.flag` to exist, even if empty. They are executed at most once per command ID, after the acknowledgement is written. The step requests a 0.5-metre change along X. Restore returns to the saved position on the same level. The engine may correct either pose for collision. Remove that flag for normal play. There is no automatic quit. A failed console call is not retried after acknowledgement. The sidecar should avoid reusing an ID for a different command.

Other scripts can read `zonem.peers`, an array of `{ id, x, y, z }` tables, and `zonem.last_command_id`. Coordinates are those supplied by the sidecar. The sidecar is responsible for sending only peers on the local level. Where the build exposes the standard HUD custom-static bindings and `cs_debug` static, the addon displays the nearest peer and distance, refreshed at most once per second. The HUD indicator is best effort and may be unavailable on builds with different bindings or UI configuration. It shares the `cs_debug` custom static with the game and other mods.

Run the standalone stubs from the repository root with `lua test/addon.lua` using Lua 5.1. The stubs cover the file protocol and command gating. They do not verify engine-specific HUD bindings or screenshot behavior in a running game.
