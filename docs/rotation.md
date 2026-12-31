# Optional new-character map rotation

Set `mapRotation` in `server.cfg` to cycle new characters through Cordon and Garbage in the chosen order. Leave it empty or omit it to keep the normal Cordon spawn. Each map may appear once, and a single-map order is supported.

```ini
simulationGame=workers/l01_escape
garbageGame=workers/l02_garbage
maxZoneWorkers=2
mapRotation=l02_garbage,l01_escape
```

Use separate provisioned worker directories for Cordon and Garbage. Garbage rotation starts and retains its worker before the server accepts connections. Cordon also stays resident. If additional maps are enabled, set `maxZoneWorkers` to at least `3` to leave capacity for their on-demand workers. Existing capacity, persistence, and portal settings still apply. Startup fails if the selected worker cannot report ready.

Cordon uses the regular slot-based Rookie Village spawn. Garbage uses the committed stock arrival beside the client's Cordon-to-Garbage bootstrap point. When `portalDir` is configured, the corresponding arrival must be present and agree with the committed route. If level geometry is configured, the server checks that each selected spawn has a clear short step in at least one cardinal direction. See the [stock map catalogue](catalogue.md) for the portal data and geometry checks.

A fresh join advances the order once after the initial checkpoint and admission. An eligible reconnect keeps its recent position, and a saved character keeps its checkpoint even when that map is outside the rotation. Both bypass the rotation. The order starts at the first entry on each server start. If character persistence is disabled, a join without an eligible reconnect takes a fresh turn. Connected players keep their positions and continue to use the ordinary travel system.

All Garbage arrivals share one fixed landing point. The checks cover stock placement and static geometry when provided. Live NPC presence and local map obstructions can still vary.

## Verification

```powershell
node --test test/rotation.test.mjs test/zones.test.mjs test/zone-capacity.test.mjs test/dedicated.test.mjs
```

The tests use synthetic workers and real loopback joins to check config validation, worker readiness gating, ordered admission, saved spawns, and cleanup. For a disposable Monolith check, start with the example order and join with two fresh identities. The first should arrive in Garbage and the second in Cordon. Rejoin with an existing identity and confirm it returns to its checkpoint, then check that the next fresh identity still receives the next scheduled map.
