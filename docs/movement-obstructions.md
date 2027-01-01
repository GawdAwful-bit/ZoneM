# Native Cordon obstruction trials

The harness selects two courses from the pinned Rookie Village collision mesh. The brush course blocks the interaction ray in both directions and clears the passable-material movement ray and capsule. The wall course blocks movement in both directions, with a clear short approach from either bank and a first capsule contact on a structural material. The current stock wall sample is raw CFORM material 19, `materials\wooden_board`, triangle 203236. The stock material catalogue also identifies bush IDs 37 and 95 as passable. [Bush collision notes](geometry.md#bush-collision)

```powershell
# Show the stock courses and repeated directions without opening a game
node harness/movement-obstructions.mjs

# Use a closed, verified, disposable Game source on the Windows host
$source = 'E:/Test/DisposableZoneM/Game'
node harness/movement-obstructions.mjs --live --source $source --work .local/movement-obstructions-run
```

The dry run verifies both stock Cordon geometry hashes. Supply `--geometry` if the extracted folder differs from `.local/geometry13/stock-surface/levels/l01_escape`. The live run uses a new isolated worker under the work folder, which must have an existing parent and sit outside the source Game. The default is three repetitions of each course in each direction for 12 trials. `--repeat` accepts 2 through 10. `--timeout-ms` defaults to 180000 and bounds the complete live run. Use a fresh work folder for each run and leave input control to the probe while it runs. Ctrl+C requests worker cleanup.

The probe places the actor once at the start of each trial and waits for the native physics pose to settle. That placement is outside the sampled movement. It aims the actor along the course and uses the configured forward key through stock press, hold, and release. Standing position samples come from the living native actor roughly every 50 ms. A brush trial must reach the opposite bank. For a wall trial, the native actor must move toward the barrier, stall while the input remains active, and remain short of the opposite bank. The runner rejects a trial that strays outside the course or finishes without enough evidence of movement and settling.

The verifier feeds the actual sampled positions, flags and timestamps to production `move` in `off`, `audit`, and `enforce` mode. It reports any rejection of native motion and which pose and acknowledgement the server code retains. Audit records the capsule outcome when consulted. Separately, each wall trial submits an in-budget direct crossing from the settled native starting pose to the opposite bank. Production authority must reject it as `OBSTRUCTED` and keep the starting pose and acknowledgement in every mode. The forged sample is confined to the offline verifier. No client receives it.

Report and native trace are retained locally. Rerun the verifier against a completed trace with the same repeat count and geometry inputs.

```powershell
node harness/movement-obstructions.mjs --trace .local/movement-obstructions-run/worker/appdata/zonem/movement-obstructions-trace.txt
node --test test/movement-obstructions.test.mjs test/movement-clearance.test.mjs test/geometry.test.mjs test/clearance.test.mjs
```

The verifier exercises the production placement and budget decision with native samples. Network receipt timing, client bridge correction and remote interpolation are outside this trial. The dry run resolved both stock courses. The focused tests covered blocked forged movement, audit versus enforcement differences, ordered trace parsing, and the actual Lua driver's stock input calls with mocked engine bindings. The live run uses Monolith's `SetActorPosition` with initial collision adjustment skipped and retained speed disabled. Ordinary teleport correction placed the actor roughly 73 cm from one starting bank. After this single placement, unmodified native physics must settle within the existing tolerance before stock movement begins.

### Native wall contact

All 12 original walks completed. The earlier uniform capsule rejected 94 native updates during three approaches to one face of the wooden wall. In that direction the main wall was as close as 277 mm to the actor axis. Two boards projected another 37 mm, one starting just above wheel centre. The original effective radius of 285 mm incorrectly covered the entire actor.

CoP PvP's `xrPhysics/PHSimpleCharacter.cpp` and both xrRazom and Monolith's `src/xrPhysics/PHSimpleCharacter.cpp` set the wheel to the full radius and the shell and head to the radius divided by 1.20. `CPHSimpleCharacter::FootProcess` also filters or redirects some wheel contacts based on the normal and movement state. ZoneM now checks a narrower upper body, filters overhanging faces from the lower sphere and allows 25 mm of compression for lateral wheel contact. The clearance approximation keeps the old floor tolerance and step limits. It does not reproduce the complete contact solver. The previous 12 trials passed replay with this change.

A fresh Windows DX11 run completed 40 trials, ten in each direction on each course. The closest main wall contact was 276.4 mm from the axis. All 1,094 native movement updates passed replay in each of the three modes. Each rejected all 20 attempted straight wall crossings with the prior pose and acknowledgement intact. The worker exited normally. All 30 focused tests passed with the local stock geometry enabled. This evidence covers standing movement on these two courses. It does not cover the precise bush from the player report, low crouches, moving objects or corrections over the network.

## Reference comparison

- Original CoP PvP exports a native actor's logical and physics positions from `CActorMP::fill_state`. `CSE_ActorMP::UPDATE_Read` imports that state, and `CActorMP::net_Import` on the receiving client buffers physics for interpolation. `virtual_move_collide_callback` filters passable contact materials. [Client export](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_export.cpp#L39) · [Server import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_server_import.cpp#L7) · [Native character contact](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrPhysics/PHCharacter.cpp#L192)
- xrRazom's `CXrrPeerAvatar::apply_player_state` consumes relayed positions and native physics, queues correction and interpolation, and has a hard placement path for initial positions with no physics sample. Its character contact also filters passable surfaces. The harness treats initialization as a separate placement and measures subsequent native movement. The peer avatar path does not supply a ZoneM authority decision. [Avatar state and interpolation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L233-L290) · [Native character contact](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrPhysics/PHCharacter.cpp#L184)
- Pinned Monolith's `LevelPressAction`, `LevelHoldAction`, and `LevelReleaseAction` dispatch through the ordinary keyboard handlers. `CActor` handles movement with its native physics controller, and `CLevel::Load_GameSpecific_CFORM` remaps material IDs before contact filtering. ZoneM's production `move` checks sequence, distance budget, the stock passable-material movement ray, and optional capsule clearance before accepting a pose. The trial reuses both paths with a separate single-actor sample and a forged server-side control. [Monolith input bindings](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L1301-L1321) · [Material remapping](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_load.cpp#L245) · [ZoneM movement](../src/world.mjs#L82)

For each follow-up, recheck CoP server and client, xrRazom host and peer, and Monolith against the current ZoneM path. Run the focused tests and record native evidence and limits before changing roadmap status. Keep private traces, assets, and worker copies out of Git. [Reference guide](references.md)
