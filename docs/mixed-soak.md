# Mixed playtest soak

## January 1 mixed endurance pass

All 25 playtest checks passed on Windows. The original memory growth did not recur. After 125 minutes of load, both real games entered Garbage, shared the worker, returned to Cordon independently with their sessions intact and exited cleanly. Only one simulation ran per visited map in each server lifetime.

Use the [paired playtest](playtest.md) with disposable Alpha, Bravo, dedicated, Cordon and Garbage directories and these switches on the fe78881 harness.

```
--native --background --lag --mixed 32 --mixed-seconds 7500 --mixed-trips 5 --mixed-protect --mixed-restart
```

Both games ran the [experimental Monolith build](native-usage.md#experimental-packet-ownership) before the later creature mapping expansion. The dedicated package predates the automatic texture change. Both disposable workers used `texture_lod 4`. The client settings were unchanged. The extra compact observer was off. TLS traffic on loopback had a 60 ms delay each way and a 128 KiB/s limit per shaped connection. Admin protection kept the two observers alive through the run, including re-entry. This test measures continuity and memory. It cannot establish survival, combat capacity or WAN performance.

| File | SHA-256 |
| --- | --- |
| Client AnomalyDX11.exe | `6541374C97DB9472E5BB3DA311D9234A804E49A16FED665DED6CD3B76F37C1E3` |
| Client zonem.script | `E8FF0E584A203E9C55DE32B5D1EB5755AB526C2994FADB4FA9275189CB8D10F2` |
| Packaged src/server.mjs | `17BA809267E6D8FB442A39C4D08118991FEB15EC113A6E914B896BB3F656BDC5` |

- Both observers saw all 30 simulated players moving. The run completed 458 individual reconnects. All connections recovered in 4.92 seconds after the shared outage and 30.77 seconds after a coordinated server restart. Each real game logged seven retries and three welcomes. The first Garbage load took 24.83 seconds and the first after restart took 18.17 seconds. Two more simulated trips used warm workers. The fifth round trip was the real pair.
- The two server lifetimes together recorded 1,239,918 movement updates, zero rejected updates, no module errors, six skipped snapshots and nine tick overruns. The longest tick was 242.64 ms. Both games recorded 15 ms p95 update intervals. The maxima were 2,487 and 2,593 ms and two and three telemetry batches were missed. Investigate these stalls separately. Update timing does not measure display presentation.
- The process sampler recorded 2,490 samples for each client over 7,506.59 seconds. Alpha rose from 4,770.25 to 4,808.44 MiB and Bravo from 4,800.72 to 4,864.45 MiB in private memory. Neither exceeded its ending value. Average CPU was 0.865 and 0.870 cores. Combined private memory peaked at 17,554.56 MiB when all four processes were present. Free system disk reached a minimum of 8.44 GiB with the 8 GiB stop enabled. Keep the reserve enabled.
- Use the [previous memory comparison](#december-31-endurance-result) and the [reference paths](native-usage.md) for context. CoP and Monolith engine stats and xrRazom's performance probe measure internal work. The external sampler follows native process identities across restarts. A forced crash without a completed save is a separate recovery test.

## December 31 endurance result

Windows, two hidden DX11 clients from the 0.6.5 test packages with the earlier 1888bbc renderer, 30 synthetic movers, two independent Anomaly workers, compact snapshots, 60 ms delay in each direction and a 128 KiB/s limit per shaped connection. This was a local simulation of network conditions. Run a disposable native pair with `--mixed 32 --mixed-seconds 7500 --mixed-trips 5 --mixed-restart --native --background --lag --compact` and two disposable worker paths as below. The changes in 0788f56 and d18a64d were made during this run and are excluded from its evidence.

The mixed phase passed in 7,505 seconds. All 459 individual reconnects, five synthetic Cordon–Garbage round trips, the full connection outage and the supervisor restart completed. The outage recovered in 4.35 seconds. After shutdown the two real clients each retried six times and the session recovered in 30.14 seconds. The initial cold Garbage load took 27.78 seconds and the first visit after restart took 22.30 seconds. Both clients reported 30 moving replicas and 17 ms p95 update intervals, with maximum intervals of 534 and 559 ms. Four telemetry batches were missed on one client and one on the other. This measures the game update callback, not display presentation.

The server recorded 1,260,850 movement updates, no rejected updates, two skipped sends, one tick over budget (85.9 ms) and no module errors across both lifetimes. The population around the fixture was sparse. This cannot establish a supported capacity for combat or an internet host.

**The full playtest failed after the endurance phase.** At the final check both actors had 5% native health, were down and rendered the correct other actor at wounded height. The ordinary standing-pair assertion timed out. The two real clients did not complete the final travel sequence. The run did not record a cause for the lost health. Do not count it as a successful two-player travel or survival run.

A separate [process trace](native-usage.md) covered the last 48.8 minutes. Private memory went from 6,670 to 9,753 MiB on Alpha and 8,667 to 12,433 MiB on Bravo. Each averaged about 0.8 logical cores. Cordon and Garbage stayed close to 5 GiB each once warm. The paging file consumed almost all of the system volume. Check resource headroom before repeating. The ongoing client growth is a release blocker.

For an isolated transport trial, `--mixed-protect` now requests the existing god mode separately for the two test characters, requiring acknowledgement on initial join and after each interruption. Nine mixed harness tests passed, including real TLS commands with simulated client acknowledgements. The option uses the disposable loopback server's owner controls with an empty item list. Ordinary sessions and unprotected runs retain survival rules. New traces include actor health and downed state when available.

CoP and pinned Monolith check GodMode in `Actor.cpp`. xrRazom uses the engine's real-time god flag in `xrr_net_manager.cpp` and handles early-outs in `xrr_bridge_player.h`. ZoneM uses the established owner command and waits for the game response. No survival or travel checks have been relaxed.

`harness/mixed-soak.mjs` adds synthetic traffic to the two-controller packaged playtest. The requested 8–32 players include the two human clients. Synthetic peers use account invites created by the same dedicated provisioner and connect through the same private TLS relay. Use the normal paired harness arguments with `--native --lag --mixed 8 --mixed-seconds 60`. Optional `--compact --pacing` verify scene revisions after a relay outage and record incoming NPC positions alongside actual attachment transforms. The harness keeps both games running through the rest of the paired assertions. Increase the count as far as 32 or the duration up to eight hours. The mixed phase is restricted to the disposable loopback Cordon fixture.

### Opt-in 48-connection tier

The proposed tier is two native observers and 46 synthetic movers. Each observer's full snapshot has its own pose and 47 nearby peers, including the other observer. `src/world.mjs::indexWorld` admits the 47 nearest remote poses on the same level and retains self separately. The full and delta snapshot paths can represent that state. The Lua world mailbox parser accepts up to 256 peer rows, and the crowd telemetry reader accepts up to 128 diagnostic rows under its existing file limit. The focused fixture verified both observers' 48-pose full and delta views, 47-peer telemetry, and removal of the farthest additional peer at the visibility boundary. Native attachment capacity and timing at that load remain unmeasured.

The planner and loopback relay support exactly 48 connections when each receives `allow48Connections: true`. The relay checks the option before creating a listener and reports its admitted capacity. `runMixedSoak` checks that capacity before marking observers or opening the metrics log. It requires the 46 bots and the other observer in each observer's network and renderer evidence. The 48 samples add `visibleCohortPeers` to the existing bot-only counts.

| Component | Integration |
| --- | --- |
| Loopback relay | The opt-in tier keeps the default capacity of eight, the ordinary 1–32 range, the per-direction queue thresholds, rate shaping and backpressure. |
| Paired playtest | The private paired playtest accepts `--mixed 48` with `--native --lag`. Only that exact option selects the expanded planner and relay at preflight. The normal 8–32 range is unchanged. |
| Provisioning and server | Pass `plan.players` to the existing provisioner. The dedicated session limit defaults to 256. Use a configuration that admits 48 and keep `maxVisible=47`. |

```js
// Apply before provisioning or starting native processes.
const total = Number(values.mixed);
const mixed = values.mixed && planMixedSoak(total, undefined, { allow48Connections: values.mixed === '48' });
// Inside the existing shaped relay setup.
relay = await startNetworkProxy({ targetPort: port, ...result.relay, ...mixed?.relayOptions });
```

At full co-location there are 2,256 remote pose slots across 48 viewers, compared with 992 across 32. The loopback fixture used 60 ms per direction and 128 KiB/s per connection. A native run still needs frame timing, recovery and resource evidence with two real clients at the larger count.

CoP's `MAX_PLAYERS_COUNT=32` is checked by the client state importer. `xrServer::MakeUpdatePackets` filters owned, network-ready relevant entities before broadcasting updates. Pinned Monolith retains the match limit and that packet path. xrRazom's HELLO handler counts peers separately from the host and enforces `xrr_max_players`, whose current console range is 1–4. ZoneM's JSON snapshots and loopback TLS relay supply separate admission and visibility limits. The reference engines do not provide a 48-connection result for this architecture. [CoP match cap](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.h) · [CoP client import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_cl_base.cpp) · [Monolith updates](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer.cpp) · [xrRazom admission](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_handshake.cpp) · [xrRazom setting](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/core/xrr_console_commands.cpp)

Twelve focused tests passed. The mixed fixture admitted all 48 TLS sessions, recovered from individual churn and a shared outage on the same relay, and ended with only the two synthetic observers online. A separate saturation test refused pair 49 before forwarding it and continued serving an admitted connection. The 8- and 32-client fixtures, address guards, rate shaping and delayed-reader checks also passed. These tests used disposable loopback listeners and synthetic controllers.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 --test-name-pattern 'provisioning plan|shared relay requires|48 co-located|48 opted-in|30 moving bots|opted-in relay passes|rate-limits both|temporarily stop consuming|limits active connections' test/mixed-soak.test.mjs test/network-proxy.test.mjs
node --test --test-concurrency=1 --test-name-pattern 'real TLS relay carries both observers|rejects non-loopback|keeps TLS end to end' test/mixed-soak.test.mjs test/network-proxy.test.mjs
```

### Protected native follow-up

A separate short run passed all 27 checks on Windows. Two disposable games used the development scripts and server with 30 synthetic peers, 60 ms per direction and 128 KiB/s per shaped connection. The command selected `--mixed 32 --mixed-seconds 120 --mixed-protect --mixed-restart --native --lag --compact --background` and separate Cordon and Garbage workers. The mixed phase took 145.9 seconds including recovery and the cold zone visit. It completed four individual reconnects, one network drop and one server restart. Both games confirmed the existing owner protection on initial join and both reconnects. Each reported full health and a 17 ms p95 game update interval at the final sample.

After the crowd left, both real games saw only each other. They moved into Garbage separately, met there, split across maps and returned to the already running Cordon simulation on the same sessions. Both games exited cleanly. Rechecked CoP `M_CHANGE_LEVEL` handling, xrRazom's host transition in `xrr_net_level_change.cpp` and the pinned Monolith level changer. The [paired route comparison](paired-route.md) still applies. This verifies short-session travel and reconnection. It does not reproduce multi-hour play or explain the unprotected health loss above.

### Windows process trace

On Windows, the mixed phase launches the [process sampler](native-usage.md) through PowerShell 7. It writes `mixed-native.ndjson` in the run directory at three-second intervals. Slots 0 and 1 are the two games. Any supplied worker and Garbage worker follow, in that order. Process generations stay separate through server restarts. The parent report includes `nativeUsage`. If the sampler fails the report marks that evidence unavailable, and no memory conclusion can be drawn. Stop requests and the parent PID limit the sampler lifetime. Windows tests used paths with spaces, punctuation and no running game in those directories.

### Endurance repeat with storage guard

Two patched DX11 games, two managed workers and 30 simulated players ran for 2,911 seconds with injected delay. The guard stopped the trial once free system storage was 11.2 MiB below its 8 GiB reserve. Both clients were alive, saw 30 movers and retained their sessions at the last sample. From the start of mixed load the two clients gained 60.9 and 76.9 MiB in private bytes. The peak increases were 66.6 and 82.6 MiB. The Cordon worker grew by 52.2 MiB. The Garbage worker started around 1,505 seconds and peaked at 3,821 MiB including startup. This run did not reach the scheduled restart or final travel checks. These are measurements from the guarded partial trial. The compact observer was disabled on this route because it requires a nearby moving NPC.

### December 31 patched client repeats

Both Windows DX11 games used the [experimental engine](native-usage.md#experimental-packet-ownership). Alpha came from a fresh full archive installation. The worker source was an earlier experimental DX11 worker. The tests used 30 synthetic movers, a 60 ms delay each way, the compact scene observer and real TLS reconnects.

- **Cordon, 120 seconds.** All 80 paired checks passed, including the restart, six individual reconnects and fresh baselines. Both clients saw all 30 movers and sampled eight NPCs. The monitor decoded 3,656 compact poses across the two games with no decoder errors. In the mixed interval the games' private bytes grew by 1.15 and 7.59 MiB respectively. Both game callback p95 values were 17 ms. Maxima were 582 and 517 ms, so occasional hitches remain. Across four tracked NPCs in each game, Alpha measured 300 ms stationary in 420,078 ms of aggregate movement and Bravo 550 ms in 417,785 ms. Longest hold in the scored intervals was 50 ms on both.
- **Cordon and Garbage, 180 seconds.** The first trial hit the system volume reserve during the second worker launch. The next used `texture_lod 4` in the two fresh workers' private `appdata/zonem-user.ltx` files. The clients retained normal settings. The run stayed above the reserve and both clients completed both directions on their original connections. The overall run failed its final compact pose requirement. During the load phase no NPC was in either view. The final Cordon sample had 53 entities with the closest about 280 m from the crossing, beyond the 120 m visibility range. That sample also projected seven entities at the village. The same assertion remains required for a compact test. Use the populated village for NPC coverage and score map churn separately.

CoP's `Layers/xrRender/Texture.cpp`, xrRazom and Monolith's `src/Layers/xrRenderDX10/dx10Texture.cpp` select lower mip levels at the higher texture LOD setting. After the private trials, new dedicated worker profiles now default to `texture_lod 4`. The stock loader skips two top detail levels on eligible textures. `prepareGame` writes this only when the dedicated worker creates a new settings file. Existing worker overrides and launcher client profiles remain unchanged. The worker and playtest suites passed 30 checks, including a second boot with an operator override. This is a memory reduction for hidden workers. They still require graphics initialization. CoP and Monolith still process ordinary network updates in `Level_network_messages.cpp`. xrRazom sends host squad member upserts in `xrr_squad_sync.cpp`. These are separate from the ZoneM scene decoder. None supplies an NPC in an empty area.

### Windows free space during a run

The Windows mixed playtest now watches the system, temporary and report volumes before launch and every second through the final assertions. It records minimum available bytes and cancels through the playtest's existing abort controller on a failed read or less than 8, 1 or 2 GiB free respectively. The controller belongs to this run. The monitor never searches for game processes, deletes files or changes Windows settings. A sudden pagefile allocation can still cross the threshold between samples. Run the [native capacity check](native-resources.md) as well.

CoP's `xrEngine/Stats.cpp` and Monolith's counterpart sample allocator activity. xrRazom's `net/xrr_perf_probe.cpp` times zones with QPC. None of those checks covers a volume shared by multiple game processes. The harness samples that host resource outside the games. The storage and mixed-soak test suites passed 12 tests including cancellation under simulated pagefile growth, and a live Windows read returned both samples on all three paths.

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
  bytesPerSecond: 128 * 1024, ...plan.relayOptions });

// After both existing controllers are online and updating the same level.
const summary = await runMixedSoak({
  plan, relay, server: host.server, localInvites: local, humans: clients,
  output: join(report, 'mixed-soak.ndjson'), disposable: true, signal,
  durationMs: 60_000, churnEveryMs: 15_000, dropAtMs: [30_000],
});
```

Pass each live playtest record with `id`, `dir`, `actor`, `state`, `scene`, `welcomes` and `exited` updated by the existing callbacks. The package must include the disposable `test.flag` and crowd telemetry hook in `zonem.script`. The module writes a private `crowd-token.txt` into each supplied mailbox using exclusive creation, reads `crowd-render.txt`, and removes its markers on exit. Position both humans where they can see all staged bots and keep them in that area. Wait for any invite queries to finish before starting a run that fills every relay slot. On a scripted outage, the existing human bridges perform their own retries.

The default run lasts 60 seconds after ramp-up, churns one bot at a time, and drops all relay sessions once halfway through for 450 ms. `dropAtMs: []` disables relay drops, and `churnEveryMs: 0` disables single-peer churn. The `durationMs` range is 600 ms to eight hours. It excludes setup, cleanup and optional zone legs, and scheduled recovery can run past the steady deadline. Give the enclosing playtest deadline enough time for those operations. Set `timeoutMs`, `sampleMs`, and an optional integer `p95Ms` to suit the test machine.

## Restart the dedicated server during load

For a restart, pass `restartServer` and optionally `restartAtMs`. When omitted, the offset defaults to two-thirds of `durationMs`. Relay drops and the restart are serialized and use distinct offsets. Keep the existing relay running and reopen the same disposable dedicated root, port, database, accounts, TLS certificate, and simulation configuration. The callback must return the replacement `host.server` and honor its abort signal. The caller owns the dedicated lifecycle, including stopping any replacement that finishes starting after cancellation.

Initialize `retries: 0` on each human record. In the existing controller `onEvent`, increment it when `m.type === 'retry'` and continue storing `welcome`, `state`, and `scene` as before. Use persistent accounts and start with live scene data on both clients.

```js
const summary = await runMixedSoak({
  plan, relay, server: host.server, localInvites: local, humans: clients,
  output: join(report, 'mixed-soak.ndjson'), disposable: true, signal,
  durationMs: 2 * 60 * 60_000,
  restartAtMs: 60 * 60_000,
  dropAtMs: [30 * 60_000],
  restartTimeoutMs: 30_000,
  maxHumanRetries: 6,
  async restartServer({ signal: restartSignal }) {
    await stop();
    await sleep(1100, undefined, { signal: restartSignal });
    const next = await run(root, { simulation });
    if (restartSignal.aborted) {
      await next.stop();
      restartSignal.throwIfAborted();
    }
    host = next;
    return host.server;
  },
});
```

`restartTimeoutMs` covers the callback and full recovery. Each human gets one successful welcome and at most `maxHumanRetries` retry events during the planned recovery window. A reconnect outside that window fails the run. After both humans restore the same world and character IDs, the harness waits for fresh snapshots, fresh scenes, and both render views without bots before rejoining the cohort. Each bot makes one explicit reconnect attempt. The phase completes after the same bot characters restore and both humans see fresh bot movement, with new move acknowledgements and scene replies for every bot. `restart-start` and `restart-end` record the transition. `serverEpoch` distinguishes dedicated counters before and after they reset.

## Assertions and report

Bots send bounded motions around their authoritative spawn and request live scenes with compact NPC decoding enabled. Each waits for its last move acknowledgement and scene reply before sending the next of that type. Synthetic inputs cover movement and scene polling. Combat and inventory interactions stay with the two human clients. The harness verifies that both human network views see every bot move and that the renderer reports the intended attachments. During single-peer churn it waits for server departure and absence in both network and renderer views before opening one replacement connection. During a relay drop it verifies the old bot connections close and both human sessions regain an empty bot view, then restores the cohort using paced single attempts. An unexpected stream failure, correction, missing view, attachment, or timeout fails the run. Final cleanup verifies the synthetic cohort has gone and both human sessions are still online.

The output is a new, versioned NDJSON file. `sample` records contain both human view counts and cumulative timing histograms summarized as positive sample count, p95 rounded up to a millisecond, and maximum. They also report stale ages, missed telemetry batches, each bot's acknowledged move and scene counts and maximum response times, production server counters, and Node process RSS, heap and CPU. The human telemetry is cumulative across startup, ramp, steady load, and recovery. Missing batches are counted, since Lua overwrites the latest sample file. `churn-*`, `drop-*` and `zone-*` bracket operations, and the final `summary` includes the loaded and cleaned-up states. Credentials and raw mailbox contents are excluded. Node process measures can include the in-process server and relay. Game and separate worker CPU are outside this sampler.

Memory in the harness is independent of run length. Each observer has a fixed histogram, a 24 KiB telemetry read limit, the latest snapshot and sample, and one motion record per bot. Each bot holds one active session and a fixed set of counters. Reports append one record at a time, so log disk usage grows with the sample count. Set `sampleMs` to control report size for a two-hour run and account separately for any histories collected by the enclosing playtest.

## Optional zone churn

Supply `zoneLevels: ['l02_garbage', 'l01_escape']` for a separate phase after steady load. The first synthetic identity, `plan.botIds[0]`, must already have a disposable server checkpoint near the verified outbound portal. Both humans stay nearby in the origin zone during the round trip. The server must have both workers and the verified return route, with the arrival point close enough for the reverse request. The module sends the normal `travel` message and waits for a new-level snapshot and scene without another login. It verifies disappearance and return in both human views. It does not prepare checkpoints, walk to remote portals, or manage workers. A missing or rejected route fails the phase. Increase `zoneTimeoutMs` and the enclosing playtest deadline for cold workers.

## Reference decisions and evidence

- **Original CoP PvP and pinned Monolith.** `xrServer::client_Destroy` erases the connection from the live client list, clears old delayed packets and game events, and can pool reconnect state. `MakeUpdatePackets` filters owned, network-ready relevant entities. The harness checks authoritative removal and both end-client views before reuse of the same ZoneM identity. The native `M_CHANGE_LEVEL` path drives an engine transition. The optional soak phase uses the already-authorized ZoneM travel path with no launcher changes. [CoP server](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp) · [Monolith server](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer.cpp) · [Monolith level handling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_messages.cpp)
- **xrRazom.** `drain_pending_disconnects` clears deferred ready work and `unregister_peer` releases the avatar, prunes the AI state cache, and drops the roster entry. The proxy path sends full player state on readiness. Its peer views also feed native scheduler distance and visibility. Those paths guide the assertions for attachment cleanup, fresh post-reconnect views, and scene traffic at capacity. ZoneM's relay and synthetic actor loop exercise its Node protocol. They do not exercise Steam transport or native xrRazom scheduling. [Disconnect handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp) · [Peer proxy](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_proxy.cpp) · [Scheduler views](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp)
- **Restart.** Original CoP and Monolith call `GetPooledState` from `xrServer_Connect.cpp` to recover state from the running server's disconnected-client pool. xrRazom's `xrr_host_save_load_refused` begins a world reload transition, with client readiness deferred until the new world is live and old connections pruned by `drop_conn`. ZoneM shuts down its dedicated listener and checkpoints its characters to SQLite. The restart assertion therefore requires persistent IDs on the replacement listener and new post-welcome snapshots and scenes. [CoP connect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_Connect.cpp) · [Monolith connect](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_Connect.cpp) · [xrRazom level transitions](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp)

```powershell
node --test --test-concurrency=1 test/mixed-soak.test.mjs test/network-proxy.test.mjs
```

The focused run passed 17 tests. An eight-connection fixture using the real dedicated `run` and `stop` recovered on the same TLS port with the same SQLite world and character IDs. Both observers received fresh scenes and saw all six bots move again. A two-hour schedule exercised retry-budget exhaustion and stopped early. A separate test verified that a stalled callback receives cancellation at the restart deadline. The fixtures use synthetic observer mailboxes and a stub simulation. Live Monolith recovery, real worker transitions, and sustained two-hour measurements remain for the disposable playtest.

The Windows CI run 53165568406 reported the stalled-callback test at about 7.5 seconds. Its 6.5-second test watchdog covered provisioning, TLS admission, steady-state entry, deliberate recovery timeout, and cleanup. That duration alone does not identify the stage that consumed the time. The test now allows 25 seconds for the full fixture and 4 seconds for ordinary state and telemetry waits. The actual restart deadline remains 500 ms. A separate four-second watchdog bounds the callback's wait for cancellation. The trace must show all eight admissions before the restart attempt, the restart deadline elapsing, and failure without a completed recovery.

CoP and pinned Monolith handle `M_CLIENTREADY` in `xrServer::OnMessage` and finish match admission in `game_sv_Deathmatch::OnPlayerConnectFinished`. xrRazom watches only ready peers in `XrrNetManager::update_host_connection_health` and drops deferred readiness when that connection disconnects. These transitions distinguish admission from a later stalled connection. In the ZoneM test, a trace of steady-state admission distinguishes fixture readiness from the callback's restart failure. [Pinned references](references.md)

## Live two-client results

The first paired Windows pass used the 0.6.5 packages, two independent Monolith games and a native Cordon worker. With 60 ms scheduled relay delay and 128 KiB/s per direction, six synthetic accounts joined the two controllers for 60 seconds. Two individual reconnects and one shared interruption passed. The server recorded 3,078 moves, zero rejections and zero tick overruns, with a maximum tick duration of 35.1 ms. Both clients recovered their characters and removed all departed attachments. During the mixed phase, p95 frame intervals were 17 and 16 ms. The entire paired run passed 78 checks. This is a short local measurement, not a supported player count or an internet soak.

## Measuring motion

The temporary [frame observer](../harness/frame-pacing.script) records host poses on delivery and reads back the visible model transform after each engine frame. It only runs with a separate pacing flag in a disposable installation. The harness creates the new script exclusively and removes it after checking its contents. Reports exclude the first batch after both players join, so startup can be measured separately. Timings include the observer's own cost.

The [analyzer](../harness/frame-pacing.mjs) counts a stationary frame when the horizontal transform changes by less than 0.1 mm. It scores intervals between consecutive moving samples spaced 40–650 ms apart at 0.35–12 m/s. Genuine stops, despawns, long gaps and teleports are excluded. Frame gaps are reported separately. These tests do not measure animation quality or camera occlusion.

Across the post-join portion of the mixed run, both observers tracked three moving stalkers. Alpha measured 921 ms stationary in 237,500 ms of combined movement, with a longest hold of 139 ms. Bravo measured 288 ms in 240,040 ms, with a longest hold of 67 ms. Both clients had p95 frame intervals of 17 ms. Maximum post-join frame gaps were 187 and 188 ms. The largest gap including startup was 3,051 ms. The longest pose holds remain under investigation.

### Paired restart command

On a disposable pair, add `--mixed 32 --mixed-seconds 90 --mixed-restart --lag --compact --background` to the private native Cordon run. Keep the window helper in the Windows server package. The playtest runner stops and reopens the same dedicated listener after the relay outage while keeping the native world worker and both game clients alive. It waits for the restart to settle before cleanup. This checks recovery from an orderly server restart under load. A power failure or worker crash requires a different test.

CoP PvP handles M_RELOAD_GAME and network disconnection via Level_network_messages.cpp, Level_network.cpp and xrServer.cpp. Pinned Monolith retains these match events. xrRazom xrr_net_level_change.cpp keeps a host save across a level reconnect and xrr_net_script.cpp distinguishes a net ID from a transient connection. Here the existing persistent ZoneM server database and fresh TLS welcome messages supply the identities for both observers and each returning synthetic character.

### Short 32-connection test

Two disposable 0.6.5 Windows launcher clients with the [updated NPC interpolator](pacing-replay.md) and a regular Cordon simulation joined 30 synthetic peers on a delayed local TLS relay. The 90-second phase used --mixed-restart, --background, --compact and --pacing. The harness counts bridge retry events separately from accepted logins. An initial test stopped at admission because the playtest adapter did not yet supply this count. A separate attempt stopped when a shared archive's file identity changed while staging another worker. The successful run used the same content checks and staged worker.

All 79 checks passed. Both observers reported all 30 simulated players moving. Three individual reconnects succeeded. Full recovery took 4.31 s for the shared outage and 4.65 s for the server restart, including bot readmission. Both real clients recorded two retries and three welcomes. The server recorded zero tick overruns, rejected moves or skipped snapshots in either half of the mixed phase. Worst tick was 5.32 ms. The 95th percentile frame interval was 18 ms on each client. The crowd sampler missed two batches for Alpha and one for Bravo.

The post-startup NPC samples measured 401 ms stationary across 336,742 ms of sustained actor motion for Alpha and 176 ms across 335,795 ms for Bravo. Longest holds were 67 and 63 ms. Worst frame intervals reached 177 and 163 ms. Four moving actors contributed per game. These traces and the earlier eight-player trial have different motion and load. Use the paired offline replay for a like-for-like comparison. This short loopback run cannot establish an internet player limit or a multi-hour survival rate.
