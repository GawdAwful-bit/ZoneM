# Native multiplayer review

Reviewed [Monolith commit 937ea5b](https://github.com/themrdemonized/xray-monolith/tree/937ea5b148244f151f7c1189b165d173fb83f166). These observations describe that branch. The binary in stock Anomaly 1.5.3 can differ.

| Native path | Implication for ZoneM |
| --- | --- |
| [xrServer.cpp, game updates and object batches](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/src/xrGame/xrServer.cpp#L293-L400) selects owned, ready, relevant entities, builds object packets and broadcasts the batch. The multiplayer update path returns immediately in single player. | Keep the server on a separate clock. Filter objects per receiver by map and position before serialization. Reusing the stock single-player loop would still require a simulation host. |
| [xrServer_updates_compressor.cpp](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/src/xrGame/xrServer_updates_compressor.cpp#L251-L268) has an optional cache for repeated updates and batches into bounded buffers. | [ZoneM replication](../src/replication.mjs) tracks each viewer's last transmitted set, sends changed poses and departures, then periodically refreshes the whole view. A newly visible stationary peer must still be sent. |
| [NET_Server.cpp](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/src/xrNetServer/NET_Server.cpp#L743-L779) examines pending sends and update cadence. | Skip snapshots for a blocked receiver without advancing its baseline. Keep transactional replies independent of snapshot scheduling. |
| [xrServer_process_update.cpp](https://github.com/themrdemonized/xray-monolith/blob/937ea5b148244f151f7c1189b165d173fb83f166/src/xrGame/xrServer_process_update.cpp#L7-L56) assumes a local sender for this object-update path. | Separate trusted world simulation from untrusted clients. The current speed budget covers a small part of that work. |

## Next integration milestones

1. Establish stable actor identity across map transitions with server-selected spawns. Map IDs and interpolation need two real clients and a deterministic replay test.
2. Extend the [Monolith renderer](../client/gamedata/scripts/zonem_render.script) beyond the shared idle model. Creation, movement, facing and removal are covered by the [paired scenario](pair-setup.md). Test observation across cell boundaries and reconnects before combat.
3. Put damage, ownership and inventory on the server. Add server simulation for relevant AI and persistent offline entities. Test cases should include simultaneous pickup, death, migration, and recovery after a server crash.
4. Profile crowded areas with realistic entities. Partitioning improves dense visibility queries, but each viewer still scans the local population. Compare cached neighborhoods and compact transport using the same traces.
