# Movement contact allowance on steep segments

The server's static movement ray accepted a near-vertical crossing of a stock wooden panel in Rookie Village when the intersection was 4 cm from the endpoint. The ray converted its 15 mm endpoint contact allowance into a fraction using horizontal displacement. On near-vertical segments that fraction reached its 20% cap, which extended the allowance along the actual ray. Both the synthetic fixture and pinned Cordon panel reproduced the acceptance in the production move path before the fix.

Walking queries now measure the same 15 mm allowance along the full three-dimensional segment, with the existing cap for very short moves. Rejection leaves the prior pose, acknowledgement, movement time and credit intact. The tests also verify retreat from exact contact, movement in open space, and passable foliage. Shot and interaction queries keep their existing contact rules. The server already uses `allowsMovement` ahead of optional capsule clearance, so this applies to supported maps with loaded geometry without an integration change. [Movement ray](../src/geometry.mjs#L236) · [Move validator](../src/world.mjs#L82)

## Session boundary review

Local prediction submits normal move samples. The server keeps the last accepted pose for corrections, and the bridge coalesces duplicate corrections. A downed actor's translation is held at its accepted coordinates by the server. Travel uses the accepted source pose to select an authored arrival, then resets the movement budget and sequence for the destination. Rejoin initializes a new connection from the restored checkpoint and its map. The fix covers samples after those boundaries through the same movement query. The regressions use offline geometry and local protocol fixtures. Native death, recovery and world rejoin timing still need a live check. [Correction handling](movement-corrections.md) · [Server session boundaries](../src/server.mjs#L443) · [Trusted placement](movement-placement.md)

## Pinned reference comparison

- CoP PvP `CSE_ActorMP::UPDATE_Read` reads the network update without applying its movement if the actor is dead. `CActorMP::postprocess_packet` buffers living remote physics, and `GE_MOVE_ACTOR` calls explicit placement. ZoneM checks the ordinary sampled segment at its separate acceptance boundary. [Server import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_server_import.cpp#L7) · [Client interpolation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L107) · [Actor placement](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor_Events.cpp#L273)
- xrRazom checks the sender for `PLAYER_STATE` before applying and relaying the sample. The receiving avatar uses native physics and interpolation for correction. ZoneM retains its own geometry check before replication. [Host movement relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L207) · [Peer correction](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L237)
- Pinned Monolith uses its actor physics controller to change stance and carries explicit placement through `GE_MOVE_ACTOR`. The change corrects the server's static contact allowance while preserving the distinct native placement path. [Monolith movement](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor_Movement.cpp#L187) · [Monolith placement](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor_Events.cpp#L297)

## Focused regression

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$env:ZONEM_MOVEMENT_GEOMETRY = '.local/geometry13/stock-surface/levels'
$env:ZONEM_CORDON_GEOMETRY = Join-Path $env:ZONEM_MOVEMENT_GEOMETRY 'l01_escape'
$env:ZONEM_PORTAL_FIXTURE = '.local/mapdata8'
node --test --test-concurrency=1 test/movement-endpoint-clearance.test.mjs test/geometry-steep-vertical.test.mjs test/geometry.test.mjs test/movement-clearance.test.mjs test/movement-obstructions.test.mjs test/movement-placement.test.mjs test/movement-corrections.test.mjs
```
