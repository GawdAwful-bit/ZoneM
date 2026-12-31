# NPC movement cadence replay

```powershell
node harness/npc-cadence.mjs
node harness/npc-cadence.mjs --baseline cc865cb
node harness/npc-cadence.mjs --working-only
node --test test/npc-cadence.test.mjs test/renderer.test.mjs test/replicas.test.mjs
```

The default compares the working Lua renderer with `git show HEAD:client/gamedata/scripts/zonem_render.script`. Use `--baseline` to retain the comparison across commits. The JSON includes the resolved baseline commit, source hashes with normalized line endings, the full delivery schedule, metrics for both NPCs, and signed working-minus-baseline deltas.

## Fixture and metrics

The replay calls the production `frame` and `accept_population` functions in Lua 5.1. It uses attachment mocks based on the renderer and replica tests and records the transforms the script actually writes. Frames advance every 16 ms for 6.528 s. The stock stalker moves at 2.4 m/s and the stock dog at 3.2 m/s. Source samples alternate between 256, 272, and 288 ms gaps. Some deliveries are held for an extra 96 or 128 ms, and every third delivered sample is repeated 64 ms later with identical rows. The path includes a heading crossing ±π, a stop, a restart, a 90° turn, and a final stop.

- **Paused frames and worst stall** use XZ moves shorter than 1 mm during the 205 measured movement frames per actor. The first 400 ms after each movement start and intentional stops are excluded. Worst stall is the longest consecutive pause in that window, in 16 ms units.
- **Speed variance** is the population variance of per-frame XZ speeds over the same frames, including pauses. The JSON also includes mean speed and the largest wrapped yaw change per frame.
- **Stop overshoot** is the farthest distance beyond the true stop, projected along the incoming heading. **Settle time** measures how long after each stop the replica took to come within 3 cm of the authored point and stay there for the rest of the stop. **Restart delay** is the delay until the first forward step of at least 1 mm on the next leg.

## Reference decisions

- **Original X-Ray PvP and pinned Monolith.** `CCustomMonster::net_Import` enqueues strictly newer timestamps. The frame path looks for states bracketing `timeServer() - NET_Latency`, interpolates those states, and uses the newest pose when the render clock is ahead. The replay therefore measures rendered frame steps, including gaps where the object holds at its newest pose. It keeps heading wrap and pose sampling separate from animation output. [Original CoP monster path](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomMonster.cpp) · [Pinned Monolith monster path](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp)
- **xrRazom.** `ALIFE_NPC_STATE_BULK` carries a host tick and sample clock. `xrr_apply_npc_state_bulk` rejects duplicates and short reordering, maps the host clock, and slews a bounded jitter margin. `apply_net_update` keeps a bounded native queue and handles long gaps and positional jumps. ZoneM's renderer accepts rows and receipt time from the scene mailbox without the host tick and sampling clock. The replay therefore delivers repeated row values with fresh receipt times and inserts short delivery delays. It evaluates the existing ZoneM renderer without adding a native queue or applying xrRazom's shorter timing constants. [Host broadcast](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/ai/xrr_ai_broadcast.cpp) · [Mirror application](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp)

## Observed comparison

Baseline `cc865cb` used fixed 200 ms interpolation. The measured working renderer, source SHA-256 `429d2d6a25c0babc1576fcdfa8a4c31a8e7aeb3a4ac1c88c2a4efb7982a533f2`, adapts position interpolation to distinct sample spacing and handles heading changes separately.

| NPC | Paused frames | Worst stall | Speed variance (m²/s²) | Overshoot at both stops | Settle time at each stop |
| --- | --- | --- | --- | --- | --- |
| Stalker | 66 → 0 | 192 → 0 ms | 2.710183 → 0.537262 | 0 → 0 m | 304/400 → 512/544 ms |
| Dog | 66 → 0 | 192 → 0 ms | 4.818102 → 0.955133 | 0 → 0 m | 352/416 → 528/560 ms |

Both versions resumed motion after 256 ms and had a 7.2° largest yaw step. The adaptive change trades longer stop settling for fewer gaps during movement on this trace. The measurements cover scripted attachment transforms under synthetic timing. Live network latency, engine physics, animation appearance, and frame rate remain outside this replay.

## Live Monolith walk

```powershell
node harness/crowd.mjs --game D:/Disposable/Game --disposable --output walk.json --npc-walk --peers 1 --seconds 12 --baseline-seconds 2
```

Use an isolated launcher game with the intended scripts already in place. The probe temporarily appends [instrumentation](../harness/npc-walk.script) to an unshared renderer, records the rendered body transform and target each frame, then restores the original bytes on clean teardown. The server sends a synthetic stock bandit walking east at 1 m/s in 250 ms increments. The report includes raw samples and `npcWalk` metrics. It ignores the first 1.3 s, compares nonzero-duration frames and counts X displacements below 1 mm. Use short runs to keep the actor nearby. This probe never starts on the public or private playtest server.

During the playtest, client scene reads were typically about 330 ms apart because the 250 ms interval was checked on 100 ms actor reports. The host worker advanced about every 250 ms. The client exhausted a 200 ms segment before more movement arrived. As in the native paths above, repeated states no longer rewind a segment. A separate heading track avoids delaying position when turning. The final tenth of longer segments has up to 100 ms of extra time to absorb jitter. Death, major displacement and clock rollback still reset interpolation.

The bridge now checks fresh scene data between actor reports with sequence deduplication and transition guards. A 250 ms client poll could still miss a whole worker tick as the clocks drifted apart. The client now requests a scene every 165 ms at most, trading more scene traffic for fewer missed poses. No change to the worker simulation rate or wire protocol.

| Local DX11 trial | Paused frames | Longest pause |
| --- | --- | --- |
| Fixed renderer, independent 250 ms polling | 384 / 1,045 | 292 ms |
| Adaptive renderer, independent 250 ms polling | 30 / 1,045 | 84 ms |
| Adaptive renderer, 165 ms polling | 2 / 871 | 3 ms |

Each row is a separate real client run on loopback. The baseline swaps the renderer only. Packet timing, frame count and scheduler load vary. This measures attachment translation under controlled input, excluding animation quality, ordinary AI decisions and internet latency. The extra scene traffic still needs scale testing.
