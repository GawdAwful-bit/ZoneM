# Trusted portal placement under capsule enforcement

Three pinned stock portal arrivals begin slightly inside walkable terrain. The usual movement validator starts its capsule sweep at the last accepted pose, so it rejects a first departure from those coordinates even when the proposed destination is clear. [Previous capsule survey](clearance.md#verification), [movement validator](../src/world.mjs#L82).

[`createPortalPlacement`](../src/movement-placement.mjs) resolves this at the trusted placement boundary. It checks the authored arrival with the existing standing capsule. If the blocking CFORM triangle is walkable and contains the point directly beneath the feet, it computes that face's height at the same XZ position. It accepts a vertical correction of at most 7.5 cm, the bound from the pinned arrival survey, after the standing capsule at the corrected point passes. It preserves the map, XZ, yaw, and both authored graph vertex IDs. A clear arrival is used as supplied. A steep face, neighboring edge, deeper overlap, blocked corrected capsule, or unverified arrival gives the caller no corrected position.

The factory takes the same CFORM buffer and `sweep` instance the dedicated server already creates. In the harness it feeds the corrected starting pose to the production `move` function. Subsequent reports still use the full distance budget, waist ray and enforcing capsule. No movement report can request a placement correction through this API.

## Integration seam

In the dedicated geometry loader, retain a resolver per level alongside the existing enforcing capsule. Once `portals.destination` has selected a trusted stock `all.spawn` arrival and the destination worker is ready, call the resolver before the transfer checkpoint and `zone` response. Use `result.pose` for both when `result.kind === 'settled'`. Keep the existing placement decision for other results. Apply it where capsule enforcement is in effect. Audit can record the candidate without substituting it. The older built-in Cordon–Garbage route payloads have no graph vertex IDs and return `unverified`. [Capsule loader](../dedicated/server.mjs#L305), [trusted portal selection and transfer](../src/server.mjs#L430), [client zone placement](../client/bridge.mjs#L402).

```js
const { sweep } = createClearance(mesh, level, materials);
const placeArrival = createPortalPlacement(mesh, level, sweep);
const result = placeArrival(trustedCatalogueArrival);
```

The dedicated server applies this correction in enforce mode only. Its TCP test checks that the target is selected by the server, a failed worker load leaves the original position intact and a successful transfer uses the same adjusted height in the message, database and reconnect. Mode defaults are unchanged. Live DX11 coverage still needs to confirm native settling and first-report behavior after the adjusted placement is applied. Longer drop, climb, dynamic obstruction and exact-wall-contact cases need separate treatment.

## Reproducing the evidence

```powershell
node harness/movement-placement.mjs
node harness/movement-placement.mjs l02_garbage l04_darkvalley l05_bar
```

The replay loads the pinned portal catalogue and matching local extracted CFORM and AI geometry. For each corrected placement, it submits the same four 25 cm cardinal reports through production `move` from the authored pose and from the corrected pose. The acknowledged directions are the ones that also pass normal movement collision checks.

The full replay kept 68 of the 71 authored placements as supplied and resolved the three shallow overlaps below. No other arrivals required correction.

| Arrival | Vertical correction | Acknowledged directions before / after |
| --- | ---: | ---: |
| Rostok → Garbage | 6.000 cm | 0 / 3 |
| Garbage → Dark Valley | 7.400 cm | 0 / 2 |
| Rostok → Bar | 5.492 cm | 0 / 4 |

```powershell
$env:ZONEM_MOVEMENT_GEOMETRY='.local/geometry13/stock-surface/levels'
$env:ZONEM_PORTAL_FIXTURE='.local/mapdata8'
node --test test/movement-placement.test.mjs
```

The synthetic regression also checks a sloped support face, wrong-zone data, a nearby edge, a wall, excessive depth and a low ceiling. The low ceiling blocks the corrected standing capsule even though the floor face on its own would allow the lift.

## Engine references

- CoP PvP imports the logical actor state on the server and buffers remote physics for interpolation on clients. Its usual contact pipeline filters passable materials. The replay preserves the authored placement separately from the client's subsequent movement reports. [CoP server import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_server_import.cpp#L14-L24), [CoP physics import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L107-L139), [CoP contact filter](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrPhysics/PHCharacter.cpp#L192).
- xrRazom distinguishes a hard placement from subsequent peer correction and schedules physics before capturing the ground-clamped state. ZoneM's Node authority has no native character controller. It can use the same distinction with a vetted static floor and keep normal checks on the first received report. [xrRazom placement and correction](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L237-L290).
- Pinned Monolith's level changer carries the authored level and game vertex IDs together with its arrival coordinates. Its native actor still chooses collision boxes in the character controller. The resolver preserves those IDs and adjusts the server's trusted Y coordinate only after validating the corrected standing capsule. [Monolith level change](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L128-L145), [Monolith collision box transitions](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor_Movement.cpp#L193-L226).
