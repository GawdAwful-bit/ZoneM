# Mixed playtest soak

`harness/mixed-soak.mjs` adds synthetic traffic to the two-controller packaged playtest. The requested 8–32 players include the two human clients. Synthetic peers use account invites created by the same dedicated provisioner and connect through the same private TLS relay. Use the normal paired harness arguments with `--native --lag --mixed 8 --mixed-seconds 60`. Optional `--compact --pacing` verify scene revisions after a relay outage and record incoming NPC positions alongside actual attachment transforms. The harness keeps both games running through the rest of the paired assertions. Increase the count as far as 32 or the duration up to eight hours. The mixed phase is restricted to the disposable loopback Cordon fixture.

## Wire into the disposable playtest

Create the plan before provisioning. Keep the existing human invite import and controllers. Use the plan's comma-separated account list and set the shared relay cap to the total player count. The existing dedicated `maxPlayers` must also accommodate the total. Keep all listeners on `127.0.0.1` and use a fresh private server root and two disposable game directories.

```js
import { planMixedSoak, runMixedSoak } from './mixed-soak.mjs';

const plan = planMixedSoak(16);
const { local } = provision(root, {
  name: 'ZoneM TLS test', host: '127.0.0.1', bind: '127.0.0.1',
  port: String(port), players: plan.players,
});

// Both controller invites use relay.port as in the existing --lag path.
const relay = await startNetworkProxy({ targetPort: port, latencyMs: 60,
  bytesPerSecond: 128 * 1024, maxConnections: plan.totalPlayers });

// After both existing controllers are online and updating the same level.
const summary = await runMixedSoak({
  plan, relay, server: host.server, localInvites: local, humans: clients,
  output: join(report, 'mixed-soak.ndjson'), disposable: true, signal,
  durationMs: 60_000, churnEveryMs: 15_000, dropAtMs: [30_000],
});
```

Pass each live playtest record with `id`, `dir`, `actor`, `state`, `scene`, `welcomes` and `exited` updated by the existing callbacks. The package must include the disposable `test.flag` and crowd telemetry hook in `zonem.script`. The module writes a private `crowd-token.txt` into each supplied mailbox using exclusive creation, reads `crowd-render.txt`, and removes its markers on exit. It does not drive the humans. Position both humans where they can see all staged bots and keep them in that area. Wait for any invite queries to finish before starting the measured run at the full 32-slot relay cap. On a scripted outage, the existing human bridges perform their own retries.

The default run lasts 60 seconds after ramp-up, churns one bot at a time, and drops all relay sessions once halfway through for 450 ms. `dropAtMs: []` disables relay drops, and `churnEveryMs: 0` disables single-peer churn. The `durationMs` range is 600 ms to eight hours. It excludes setup, cleanup and optional zone legs, and scheduled recovery can run past the steady deadline. Give the enclosing playtest deadline enough time for those operations. Set `timeoutMs`, `sampleMs`, and an optional integer `p95Ms` to suit the test machine.

## Assertions and report

Bots send bounded motions around their authoritative spawn and request live scenes with compact NPC decoding enabled. Each waits for its last move acknowledgement and scene reply before sending the next of that type. Synthetic inputs cover movement and scene polling. Combat and inventory interactions stay with the two human clients. The harness verifies that both human network views see every bot move and that the renderer reports the intended attachments. During single-peer churn it waits for server departure and absence in both network and renderer views before opening one replacement connection. During a relay drop it verifies the old bot connections close and both human sessions regain an empty bot view, then restores the cohort using paced single attempts. An unexpected stream failure, correction, missing view, attachment, or timeout fails the run. Final cleanup verifies the synthetic cohort has gone and both human sessions are still online.

The output is a new, versioned NDJSON file. `sample` records contain both human view counts and cumulative timing histograms summarized as positive sample count, p95 rounded up to a millisecond, and maximum. They also report stale ages, missed telemetry batches, each bot's acknowledged move and scene counts and maximum response times, production server counters, and Node process RSS, heap and CPU. The human telemetry is cumulative across startup, ramp, steady load, and recovery. Missing batches are counted, since Lua overwrites the latest sample file. `churn-*`, `drop-*` and `zone-*` bracket operations, and the final `summary` includes the loaded and cleaned-up states. Credentials and raw mailbox contents are excluded. Node process measures can include the in-process server and relay. Game and separate worker CPU are outside this sampler.

## Optional zone churn

Supply `zoneLevels: ['l02_garbage', 'l01_escape']` for a separate phase after steady load. The first synthetic identity, `plan.botIds[0]`, must already have a disposable server checkpoint near the verified outbound portal. Both humans stay nearby in the origin zone during the round trip. The server must have both workers and the verified return route, with the arrival point close enough for the reverse request. The module sends the normal `travel` message and waits for a new-level snapshot and scene without another login. It verifies disappearance and return in both human views. It does not prepare checkpoints, walk to remote portals, or manage workers. A missing or rejected route fails the phase. Increase `zoneTimeoutMs` and the enclosing playtest deadline for cold workers.

## Reference decisions and evidence

- **Original CoP PvP and pinned Monolith.** `xrServer::client_Destroy` erases the connection from the live client list, clears old delayed packets and game events, and can pool reconnect state. `MakeUpdatePackets` filters owned, network-ready relevant entities. The harness checks authoritative removal and both end-client views before reuse of the same ZoneM identity. The native `M_CHANGE_LEVEL` path drives an engine transition. The optional soak phase uses the already-authorized ZoneM travel path with no launcher changes. [CoP server](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp) · [Monolith server](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer.cpp) · [Monolith level handling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_messages.cpp)
- **xrRazom.** `drain_pending_disconnects` clears deferred ready work and `unregister_peer` releases the avatar, prunes the AI state cache, and drops the roster entry. The proxy path sends full player state on readiness. Its peer views also feed native scheduler distance and visibility. Those paths guide the assertions for attachment cleanup, fresh post-reconnect views, and scene traffic at capacity. ZoneM's relay and synthetic actor loop exercise its Node protocol. They do not exercise Steam transport or native xrRazom scheduling. [Disconnect handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp) · [Peer proxy](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_proxy.cpp) · [Scheduler views](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp)

```powershell
node --test --test-concurrency=1 test/mixed-soak.test.mjs test/network-proxy.test.mjs
```

The focused run passed 14 tests. The 8-connection fixture exercised real provisioning, production TLS, synthetic scene traffic, single-peer churn, a shared outage, and a scripted transfer in both directions. At 32 connections both observers saw movement from all 30 synthetic peers and the server returned to two connections. Failure cases verify that missing telemetry removes the markers and that a rejected bot also removes already admitted bots. The fixture supplies synthetic observer mailboxes and a stub zone worker. Live Monolith frame timings, real worker transitions, and sustained playtest load remain to be measured in the disposable playtest.

## Live two-client results

The first paired Windows pass used the 0.6.5 packages, two independent Monolith games and a native Cordon worker. With 60 ms scheduled relay delay and 128 KiB/s per direction, six synthetic accounts joined the two controllers for 60 seconds. Two individual reconnects and one shared interruption passed. The server recorded 3,078 moves, zero rejections and zero tick overruns, with a maximum tick duration of 35.1 ms. Both clients recovered their characters and removed all departed attachments. During the mixed phase, p95 frame intervals were 17 and 16 ms. The entire paired run passed 78 checks. This is a short local measurement, not a supported player count or an internet soak.

## Measuring motion

The temporary [frame observer](../harness/frame-pacing.script) records host poses on delivery and reads back the visible model transform after each engine frame. It only runs with a separate pacing flag in a disposable installation. The harness creates the new script exclusively and removes it after checking its contents. Reports exclude the first batch after both players join, so startup can be measured separately. Timings include the observer's own cost.

The [analyzer](../harness/frame-pacing.mjs) counts a stationary frame when the horizontal transform changes by less than 0.1 mm. It scores intervals between consecutive moving samples spaced 40–650 ms apart at 0.35–12 m/s. Genuine stops, despawns, long gaps and teleports are excluded. Frame gaps are reported separately. These tests do not measure animation quality or camera occlusion.

Across the post-join portion of the mixed run, both observers tracked three moving stalkers. Alpha measured 921 ms stationary in 237,500 ms of combined movement, with a longest hold of 139 ms. Bravo measured 288 ms in 240,040 ms, with a longest hold of 67 ms. Both clients had p95 frame intervals of 17 ms. Maximum post-join frame gaps were 187 and 188 ms. The largest gap including startup was 3,051 ms. The longest pose holds remain under investigation.
