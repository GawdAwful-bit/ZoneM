# Shot timing before server receipt

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/shot-rewind.mjs
node harness/shot-rewind.mjs --profile relay60Slow --details
node --test --test-concurrency=1 test/shot-rewind.test.mjs test/combat-replay.test.mjs
```

The replay runs the production Lua attachment renderer against an authored stalker crossing and reversal at 15 metres. Shots use the resulting attachment positions at four phases of the scene interval. Each profile produces 23 centered shots and 46 deliberate misses offset by 0.56 metres. The baseline drives production `createScene`, magazine confirmation, connector capture and dispatch with the same ray and clock. The synthetic worker acknowledges mailbox commands. The prototype returns a historical contact for comparison without sending a command.

## Timing inputs

- The model uses an occupied worker sample every 170 ms, a 50 ms connector poll, a 40 ms bridge poll, 16 ms game frames and a scene request/read every 176 ms. The 176 ms cadence represents a 165 ms gate checked on 16 ms frames. The 170 ms writer represents the two 85 ms passes used in the earlier scheduling model. The published Lua renderer computes its own interpolation. [Motion pacing measurements](motion-pacing.md).
- The 60 ms profile uses the configured per-direction delay from the native loopback relay run. The jitter profile cycles through values within the earlier 17–45 ms uplink and 23–75 ms downlink impairment. The gap profile adds a 280 ms FIFO hold. Scenario send-to-receipt times include the bridge poll. These are modeled inputs anchored to the measured and configured loopback runs. [Protocol timing and native relay](network-timing.md).
- Walk speed is 1.6 m/s, with a 1.0 m/s comparison from the prior cadence probe. The scene timeline and authored path are deterministic. The static-clear matrix represents the geometry in the scripted crossing. The rejection fixtures introduce an obstructed endpoint. [NPC cadence probe](npc-cadence.md).

## Results

Each row contains 23 centered shots. “Newest pose” replaces interpolation with the last scene pose already visible to the client. “Rendered at fire” traces the same centered rendered aim against the most recent server snapshot at local fire time. Receipt uses the real connector. The differences are conditional timing effects because target reversal can also bring a previously missed target back into the ray.

| Profile | Send to receipt p95 / max | Newest pose misses at fire | Rendered misses at fire | Production misses at receipt | Centered shots lost between fire and receipt |
| --- | ---: | ---: | ---: | ---: | ---: |
| Clean | 32 / 32 ms | 5 | 22 | 23 | 1 |
| 60 ms relay | 92 / 92 ms | 3 | 21 | 22 | 2 |
| 60 ms relay, 1 m/s | 92 / 92 ms | 3 | 13 | 18 | 5 |
| Jitter | 77 / 77 ms | 6 | 21 | 23 | 2 |
| Jitter plus hold | 77 / 136 ms | 7 | 21 | 23 | 2 |

The p95 interpolation offset from the newest delivered pose is 0.279–0.581 m across these profiles. The production human capsule radius is 0.33 m. No centered shot that acquired the intended target at receipt was lost during later dispatch in this matrix. The existing replay separately checks post-receipt correction and its rejection gates. [Post-receipt timing](shot-timing.md).

| Profile | Fixed rewind | Centered hits production / prototype | Deliberate misses credited production / prototype |
| --- | ---: | ---: | ---: |
| Clean | 300 ms | 0 / 20 | 23 / 16 |
| 60 ms relay | 450 ms | 1 / 23 | 20 / 0 |
| 60 ms relay, 1 m/s | 450 ms | 5 / 23 | 22 / 0 |
| Jitter | 400 ms | 0 / 23 | 23 / 2 |
| Jitter plus hold | 400 ms | 0 / 20 | 21 / 6 |

Centered and deliberate-miss classifications are relative to the rendered capsule in this scenario. A deliberate visual miss can intersect an actual current server capsule. The fixed rewind improves centered-hit coverage here, but its 16 visually false contacts on the clean trace make it unsuitable as a live default. Test authenticated scene revision and clock-age evidence on paired clients before choosing a production policy. Include miss controls, reversing targets and cover in that trial.

## Prototype bounds

Compute one `viewAt` from server receipt time and the profile's fixed rewind estimate. Require a bracket of server-owned observations already available at receipt. The prototype accepts no client time, victim ID, NPC position or rewound shooter position. It keeps at most 32 frames and 112 scoped rows per frame. History is restricted to the same level, with maximum age of 650 ms, dispatch delay of 350 ms, frame gap of 250 ms and target displacement of 1.2 m. A future or stale estimate fails without a search for more favorable timestamps.

The trace uses the existing muzzle, facing and capsule checks. Require the same lifetime, kind, section and story authority continuously from bracket through dispatch. Reject an actor entering only one side of the historical bracket, a different current victim, a missing observation, a changed lifetime, observed death or an obstructed endpoint. Geometry is required for the prototype. These checks cover observed frames. A gap between snapshots can still hide movement or a short-lived blocker, and a fixed server estimate cannot reconstruct the exact frame seen by a player.

## Reference paths

- CoP's actor import uses server-time movement samples for correction. The match-side `GE_HIT` handler separately queues `GAME_EVENT_ON_HIT` for a hit already resolved by the bullet producer. The prototype retains ZoneM's server-side target selection because the ZoneM peer sends a ray intent. [CoP actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp) and [CoP match hit](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757).
- xrRazom corrects and interpolates a peer avatar, while `PEER_NPC_HIT` names a locally hit mirror target. The host authenticates the origin, resolves the proxy and checks native life and relation before applying to the named ID. The replay treats interpolation and damage as separate paths and uses ZoneM history to select the victim. [xrRazom avatar](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L255) and [xrRazom hit handler](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L115).
- Pinned Monolith emits `GE_HIT` for the object selected by native bullet tracing and keeps the delayed match event path. The replay compares ZoneM capsule decisions and worker commands. It cannot establish native collision, damage or a live miss rate. [Monolith bullet trace](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_bullet_manager_firetrace.cpp#L358) and [Monolith server event](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_event.cpp#L145).
