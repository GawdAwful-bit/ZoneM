# Session-scoped scene revision replay

```powershell
$env:TEMP = $env:TMP = (New-Item -ItemType Directory -Force .local/shot-temp).FullName
node harness/shot-revisions.mjs
node harness/shot-revisions.mjs --profile gap --details
node --test --test-concurrency=1 test/shot-revisions.test.mjs test/shot-rewind.test.mjs
```

The experiment reuses all five [shot-rewind profiles](shot-rewind.md), the same 23 centered and 46 deliberate-miss rays per profile, the production compact scene encoder and decoder, and the production Lua attachment renderer. Production still runs magazine confirmation, target capture and worker command dispatch on those rays. The two historical strategies only report decisions. No native game or listener starts.

## Protocol under test

The server keeps up to 32 issued scene revisions for one authenticated connection and the immutable poses it actually sent with each revision. Each issue carries a random 128-bit token. Each application echo references the applied revision and its token. A shot must reference the latest accepted echo and have a distinct increasing action sequence. Neither message supplies a position, target or clock. Server arrival times and the scene's sampled age supply the bounds. The existing `npcRev` number is the revision in this experiment. The token and application echo are proposed additions. The current production decoder removes the revision from its decoded output before Lua reads the scene mailbox. [Production scene codec](../src/replication.mjs).

For each echo, use the downlink envelope, time since issue and uplink plus bridge-poll envelope to enumerate the possible application slots. Require one supported slot on the replay's server-known 176 ms read schedule. For a shot, enumerate every 16 ms fire frame consistent with its arrival, the uplink envelope and the last confirmed application. Refuse uncertainty spanning more than 128 ms or a newer unconfirmed revision that might already have applied. Lua reconstruction uses only issued poses through the echoed revision. Every plausible fire frame must trace to the same victim. The accepted shooter pose stays current.

Reject another connection's token, mismatched or unknown tokens, duplicate or regressed echoes and intent sequences, impossible or ambiguous echo timing, and scenes or supporting poses older than 650 ms. After the baseline, allow a skipped revision only if the earliest possible delivery of every skipped revision falls in the same read slot as the acknowledged revision. The mailbox retains the newest scene at that read. Any gap that might hide an earlier application breaks the renderer chain until a new scope with an established renderer reset. Receiving a full network baseline alone does not reset that chain. The fixture also rejects changes to the enrolled replica identity across its observed scene prefix. At contact validation, require the target to predate the supporting revision and remain present, alive and under the same authority through dispatch. Reuse the previous 350 ms dispatch, 250 ms history gap, 1.2 m displacement and static obstruction bounds. A different first victim at any admissible fire frame or sampled world frame vetoes the contact. [Previous fixed-time model](shot-rewind.md#prototype-bounds).

## Results

Counts are centered shots selected and deliberate visual misses credited. Production numbers refer to dispatched mailbox commands. Historical numbers refer to contacts that passed the offline checks.

| Profile | Production hits / false hits | Fixed rewind hits / false hits | Revision replay hits / false hits | Centered revisions withheld |
| --- | ---: | ---: | ---: | ---: |
| Clean | 0 / 23 | 20 / 16 | 19 / 0 | 4 |
| 60 ms relay | 1 / 20 | 23 / 0 | 21 / 0 | 2 |
| 60 ms relay, 1 m/s | 5 / 22 | 23 / 0 | 21 / 0 | 2 |
| Jitter | 0 / 23 | 23 / 2 | 21 / 0 | 2 |
| Jitter plus hold | 0 / 21 | 20 / 6 | 7 / 0 | 16 |

In the clean trace two ordered scene replies reach one Lua mailbox read, so one revision is decoded but never applied. Rejecting every gap previously withheld all 23 centered shots. The timing check now reconstructs these reads. Four shots still lack recent supporting samples. At the 176 ms boundary, a revision sent at 176 ms can reach the previous read, while one sent at 177 ms cannot. The focused test rejects the first gap and verifies the exact applied revision history for the second. In the hold trace, thirteen centered shots follow a gap, two have ambiguous firing times, and one has stale evidence. The six withheld centered shots in the other impaired profiles exceed the age limit on the supporting world sample. No sampled deliberate visual miss passed the revision policy. This finite fixture does not rule out false hits under other paths or dishonest but plausible application timing.

The replay knows the modeled client read cadence and phase from the beginning of the scope. The real server has neither a verified render clock nor proof that the holder of a valid token actually displayed the frame. Application echoes can prove possession and expose certain timing and ordering violations. A client can still misreport a plausible observation that fits both. The Lua replay here covers one enrolled stalker. The contact tests separately inject nearer actors, shifting first victims and occlusion. They do not reconstruct a live multi-actor scene, native animation hitboxes or WAN timing. Before considering deployment, measure feasible application phase bounds on rendered clients and deliberate coalescing. Evaluate a bounded renderer re-anchor that keeps gaps fail-closed while restoring coverage after a verified reset.

## Reference decisions

- CoP's `CActorMP::net_Import` rejects old timestamps and replaces a duplicate sample before the short correction queue. The match then processes `GAME_EVENT_ON_HIT` separately. Use the ordering and bounded-history ideas while keeping ZoneM's authoritative ray selection instead of accepting a client hit target. [CoP actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L147) and [CoP hit path](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757).
- xrRazom's bulk mirror reader rejects duplicate and reordered unreliable ticks and estimates a presentation clock from host stamps. Its peer NPC hit handler separately uses a named target and authenticated sender. ZoneM has an ordered compact scene stream that can still coalesce between the bridge and Lua. The experiment scopes application echoes to one connection and reconstructs from its issued scene poses. [xrRazom bulk mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L647) and [xrRazom peer hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L115).
- Pinned Monolith chooses two native movement keyframes using a delayed clock and holds the latest state outside the interpolation range. The replay executes the current ZoneM Lua renderer because its adaptive segments and mailbox application order determine what the user sees. Native and ZoneM hit attribution remain separate from this renderer evidence. [Monolith interpolation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L481) and [ZoneM Lua scene application](../client/gamedata/scripts/zonem.script#L1926).
