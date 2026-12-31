# Scene bandwidth at the 0.6.2 movement cadence

```powershell
node harness/scene-load.mjs --clients 64 --npcs 160 --seconds 8 --ref cc6e50e
node --test test/scene-load.test.mjs
```

The harness runs one dedicated Node server child per cadence, with the real playtest join, movement, and scene handlers on ephemeral loopback ports. With `--ref`, the child loads the committed server modules via `git show`. `cc6e50e` reports package version 0.6.2 and build `cordon-153-mt20261226-8`. Omitting `--ref` runs the current workspace sources. The test uses an in-memory world and synthetic accounts. It launches no simulation worker or game and makes no external connection.

Clients send small accepted moves every 100 ms and valid scene requests on a staggered 250 ms or 165 ms schedule. Each phase gets a fresh cohort and a warm-up scene. Stock-shaped stalker and mutant rows update every 240 ms and pass through the real population parser and spatial query. The hotspot keeps 160 NPCs near the cohort, so every measured scene contains the production limits of 112 NPC rows and 47 peer rows. The shorter cadence models the 0.6.2 scene poll interval. The actual Lua and bridge timers can add latency between those requests.

The report counts newline-framed JSON bytes at the TCP endpoints. Per-client and aggregate figures cover scene payloads and the rest of the measured stream separately. Rates use the configured measurement window, with the last issued scene's reply counted during drain if necessary. Join and warm-up traffic, TCP/IP framing, and TLS overhead are outside the accounting. Missed cadence slots include outstanding replies or a client timer that missed its deadline. The server counters include tick time, snapshots, overruns, skipped writes, rejected requests, CPU relative to one logical core, event-loop delay and population-view cost. `maxTickMs` spans the server process lifetime and describes the normal player snapshot tick. Scene reply RTT and population-view time are separate measurements.

## 64-client run on committed 0.6.2

On Node 24.18.0 for Windows, both phases had 160 server ticks, 10,240 player snapshots and around 5,115 accepted moves. Both recorded zero rejected requests, skipped writes and overruns. Three scheduling slots were missed per phase, and issued requests drained successfully. Maximum scene reply size was 23,497 bytes.

| Metric | 250 ms | 165 ms |
| --- | ---: | ---: |
| Scene replies per client per second | 3.994 | 6.057 |
| Mean scene upload per client | 0.534 kB/s | 0.811 kB/s |
| Mean scene download per client | 93.44 kB/s | 141.69 kB/s |
| Aggregate scene upload | 34.19 kB/s | 51.88 kB/s |
| Aggregate scene download | 5.980 MB/s | 9.068 MB/s |
| Mean total download per client | 137.82 kB/s | 185.96 kB/s |
| Aggregate total upload | 100.25 kB/s | 118.01 kB/s |
| Aggregate total download | 8.820 MB/s | 11.901 MB/s |
| Scene reply RTT p95 | 3.53 ms | 3.76 ms |
| Maximum player snapshot tick | 4.07 ms | 5.43 ms |
| Population query mean | 0.031 ms | 0.028 ms |

The 165 ms cadence raised scene download by 51.6% and total download by 34.9%. Other download traffic stayed close to 2.84 MB/s. This is a short, intentionally crowded LAN-side fixture. The short CPU samples varied between runs. The results do not establish a hosting ceiling or measure worker simulation, the client renderer, internet RTT, or slow receivers. The production request limiter charges two tokens per scene against a replenishment of 40 tokens/s. The observed per-client movement and scene rates stayed within that budget.

## Reference decisions

- **Original X-Ray PvP and pinned Monolith.** `xrServer::MakeUpdatePackets` filters ready, owned and relevant entities, writes binary entity chunks and sends object updates at `net_sv_update_rate`. CoP's update compressor can conditionally compress or suppress repeated update data. `Level_network_messages` imports the object batch separately from game updates. The benchmark likewise reports ZoneM's player replication separately from the changed NPC and status cadence. It measures ZoneM's current wire format without transferring binary packet assumptions to the comparison. [CoP server updates](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp) · [CoP compressor](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_updates_compressor.cpp) · [Monolith receiver](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_messages.cpp)
- **xrRazom.** `xrr_ai_broadcast` schedules NPC checks per peer using relevance, emits field masks against prior sent state with a full heartbeat, and sends `ALIFE_NPC_STATE_BULK` unreliably. ZoneM 0.6.2 replies to each scene request with the full interested NPC rows over TCP, including when several requests see the same population sample. The benchmark keeps the population refresh frequency fixed and changes only the scene request cadence, so it captures the cost of repeated full rows. Any move to deltas would need an explicit baseline and repair contract for ZoneM's stream. [xrRazom state broadcast](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/ai/xrr_ai_broadcast.cpp)

## Negotiated NPC rows on the development branch

Run `node harness/scene-load.mjs --clients 64 --npcs 160 --seconds 8 --compact`. Clients through 0.6.4 use full rows. Version 0.6.5 requests compact rows on live joins. Both ends must support the option. The server only changes encoding on an explicit request.

On the ordered TCP stream the first scene and every thirtieth subsequent scene send a full list. Intermediate replies send indices into the preceding recipient list in the new order. A pose change carries the index plus X, Y, Z and yaw. A new entity or any other change, including a weapon, shot, target, wound or death, sends its full row. Omission removes the row. A new connection or zone response clears the list. A bad reference or gap fails decoding and requires a new baseline. A transport that can drop replies would need a different acknowledgement scheme.

| Measurement | 250 ms | 165 ms |
| --- | ---: | ---: |
| Aggregate scene download | 2.046 MB/s | 2.480 MB/s |
| Aggregate total download | 4.878 MB/s | 5.319 MB/s |
| Scene reply RTT p95 | 3.75 ms | 3.68 ms |
| Responses | 2,046 | 3,101 |
| Missed cadence slots | 2 | 3 |

At 165 ms scene traffic fell about 73% relative to the 0.6.2 run. Neither compact phase recorded a server overrun, skipped snapshot or rejection. These are separate short loopback runs on synthetic populations. The [regressions](../test/scene-delta.test.mjs) cover compatibility, movement, order, metadata, invalid references and recovery boundaries. Real internet timing remains open.
