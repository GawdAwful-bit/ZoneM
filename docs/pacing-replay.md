# NPC pacing replay from playtest samples

Replay the two private timing logs through the Lua renderer with Node 24. The commands emit aggregate metrics to stdout. The input logs and their coordinate rows stay local.

```powershell
node harness/pacing-replay.mjs --baseline 3be3fc5 artifacts/playtest-1798706163142/alpha-pacing.txt artifacts/playtest-1798706163142/bravo-pacing.txt
node harness/npc-cadence.mjs --baseline 3be3fc5
node --test test/pacing-replay.test.mjs test/npc-cadence.test.mjs test/replicas.test.mjs test/renderer.test.mjs test/frame-pacing.test.mjs
```

The logs contain frame times and the horizontal target and rendered positions of visible NPCs. The observer first records a changed target on the render callback after the scene was accepted. The replay therefore delivers each first-seen change at the preceding frame's time, then samples the actual transform written by stock attachment mocks. Repeated target coordinates carry no new movement sample. The input supplies neither a host clock nor exact receipt times, and the replay supplies a flat elevation and neutral yaw. The separate cadence test exercises yaw, stops, restart and duplicate deliveries. [Observer](../harness/frame-pacing.script), [client callback order](../client/gamedata/scripts/zonem.script#L2062), [synthetic cadence](npc-cadence.md).

## Decision and results

The renderer still estimates cadence from distinct poses. During sustained updates, the new window limits how far a short gap can pull that estimate down. It blends through the first 88% of the segment on a shorter nominal window, then spends the remaining confirmed displacement over a slower tail. The sustained segment ends at the later of 435 ms and the nominal window plus 90 ms, bounded by the 450 ms nominal cap. The position stays between its drawn starting point and the last received target. First movements keep the existing 200 ms minimum window, and displacement over 5 m still snaps the replica. [Cadence estimator](../client/gamedata/scripts/zonem_render.script#L670), [fraction and placement](../client/gamedata/scripts/zonem_render.script#L874).

The table compares the same input and frame sequence under baseline `3be3fc5` and the changed renderer. Pause time sums frame intervals with less than 0.1 mm of horizontal movement, and longest pause is measured within a target interval. Only consecutive walking or running intervals contribute, with device frame gaps over 100 ms omitted from the motion scores. Relative speed variance weights per-frame speed errors by frame duration, scaling each error by the corresponding target interval's mean speed. The target gap is spatial distance to the newest target. It measures positional lag in this replay and cannot establish end-to-end network delay.

| Input | Target gap median / p95 | Pause time | Longest pause | Relative speed variance | Mean target gap | p95 target gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Alpha | 204 / 360 ms | 988 → 426 ms | 139 → 56 ms | 0.396 → 0.366 | 0.181 → 0.191 m | 0.370 → 0.377 m |
| Bravo | 297 / 360 ms | 357 → 296 ms | 67 → 50 ms | 0.400 → 0.369 | 0.185 → 0.195 m | 0.376 → 0.383 m |

The original live transforms measured 921 ms of pause on Alpha and 288 ms on Bravo. Baseline replay measured 67 ms and 69 ms more, respectively. This makes the smaller Bravo improvement sensitive to timing reconstruction. The modified renderer needs a live run to confirm the size of the effect and its appearance with native animation. In the synthetic cadence test both NPCs still had zero paused frames, resumed locomotion after 256 ms, and had zero overshoot. Stalker stop settling was 512/528 ms versus 512/544 ms, and dog settling stayed at 528/560 ms. The replay regression also checks a 360 ms gap, a teleport while blending, removal and clock reset.

## Engine references

- Original CoP `CCustomMonster::net_Import` stores newer timestamped states. Its frame path interpolates between bracketed states and holds the newest when the render clock exceeds the queue. The ZoneM tail likewise ends at the last confirmed position. [CoP monster interpolation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomMonster.cpp#L465-L525).
- xrRazom's NPC bulk reader rejects duplicates and reordered ticks, then uses the transmitted host sample clock to estimate a jitter margin. ZoneM's Lua scene rows only expose receipt time. The replay measures distinct position deliveries and the renderer uses a bounded tail based on those observations. [xrRazom NPC state import](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L643-L712).
- Pinned Monolith retains the native queue and newest-state fallback for real monsters. ZoneM's client displays Lua attachments, so this change lives in their position interpolation. The cadence and replica suites cover the attachment API, gait, death and hit reactions. [Monolith monster interpolation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L475-L545).
