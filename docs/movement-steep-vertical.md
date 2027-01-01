# Vertical movement through steep static faces

The server accepted a 0.8 m vertical move through stock Cordon CFORM triangle `216614`, a tilted wooden panel in Rookie Village (material `19`). The same segment with 2 mm of horizontal drift returned `OBSTRUCTED`. Normal movement bypassed its wall check below 1 mm of horizontal travel, even when the waist ray crossed a solid face.

Normal reports now run the indexed waist ray for vertical travel as well. They keep the steep-face filter, passable foliage IDs and existing endpoint tolerance. Rejection retains the last accepted pose, sequence and distance credit. A clear vertical report in Rookie Village still advances the pose and acknowledgement. Trusted portal placement and admin noclip continue through their existing server branches. [Collision query](../src/geometry.mjs#L235) · [Movement validation](../src/world.mjs#L82) · [Trusted travel and noclip](../src/server.mjs#L466)

## Reference decisions

- CoP PvP's `CSE_ActorMP::UPDATE_Read` imports the reported pose and physics state on the server. `CActorMP::net_Import` buffers receiving-client updates, and the native character callback filters passable contacts. `GE_MOVE_ACTOR` calls `MoveActor` for explicit placement. ZoneM retains the distinction between ordinary movement and trusted placement and checks the ordinary segment at its separate authority boundary. [Server import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_server_import.cpp#L7) · [Client import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L11) · [Contact filter](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrPhysics/PHCharacter.cpp#L186) · [Actor placement event](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor_Events.cpp#L273)
- xrRazom's host checks the owner of `PLAYER_STATE`, applies the sample and relays it to peers. `CXrrPeerAvatar::apply_player_state` uses the relayed state for avatar interpolation. ZoneM validates its accepted pose before replication. The xrRazom avatar path has no comparable server CFORM sweep to reuse. [Host relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L187) · [Avatar update](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L136)
- Pinned Monolith remaps CFORM material IDs and filters passable character contacts. Its level changer supplies authored graph vertices, pose and angle. ZoneM retains its raw-material filter for the static ray and keeps authored arrival placement separate from sampled motion. [CFORM remapping](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_load.cpp#L223) · [Contact filter](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrPhysics/PHCharacter.cpp#L184) · [Level changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L128)

## Verification

Set the geometry and portal variables to private stock extractions. The Cordon test verifies the `level.ai` and `level.cform` hashes through the existing obstruction harness.

```powershell
$env:ZONEM_MOVEMENT_GEOMETRY = '.local/geometry13/stock-surface/levels'
$env:ZONEM_CORDON_GEOMETRY = Join-Path $env:ZONEM_MOVEMENT_GEOMETRY 'l01_escape'
$env:ZONEM_PORTAL_FIXTURE = '.local/mapdata8'
node --test test/geometry-steep-vertical.test.mjs test/geometry.test.mjs test/movement-clearance.test.mjs test/movement-obstructions.test.mjs test/movement-placement.test.mjs
```

The stock and synthetic crossing assertions reproduced the defect before the fix. All 28 focused tests passed with stock fixtures, including foliage and Cordon-linked arrivals. The replay exercises the production movement decision offline. Live jump and fall traces around slanted faces remain unverified. The waist ray still samples a single height and gives the endpoints a contact margin. Dynamic doors require separate authority. [Movement clearance replay](movement-clearance.md) · [Native wall contact evidence](movement-obstructions.md) · [Reference guide](references.md)
