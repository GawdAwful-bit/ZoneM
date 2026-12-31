# ZoneM soak harnesses

## Isolated native host soak

Use Node.js 24 or newer and a disposable Cordon worker directory already provisioned by `dedicated/worker.mjs setup`. Pass the worker root that contains `.zonem-host`. The wrapper starts one private Monolith worker and shuts it down through the worker's normal stop path. It requests a fresh session with persistence disabled. Use a new output filename in an existing directory. The harness opens it exclusively.

```powershell
node harness/soak.mjs --worker "$env:ZONEM_SOAK_WORKER" --seconds 30 --output .local/host-soak-smoke.ndjson --clients 8 --sample-ms 1000
node harness/soak.mjs --worker "$env:ZONEM_SOAK_WORKER" --seconds 14400 --output .local/host-soak-4h.ndjson --clients 64 --churn-ms 2500 --sample-ms 5000
```

`--seconds` is the total traffic time across two equal phases. The hotspot phase runs first, followed by the distributed phase. Each phase spawns its own loopback `population-load.mjs` benchmark with controlled reconnect churn against the same worker. Worker startup, distributed placement, final response drain, and shutdown add wall time. The benchmark reads the worker population mailbox and sends no worker gameplay commands. The wrapper uses the worker’s quit mailbox only to shut down its own process.

| Option | Default | Range or behavior |
| --- | ---: | --- |
| `--worker` | required | Root of a provisioned disposable worker. |
| `--output` | required | New NDJSON report file. |
| `--seconds` | required | 1–604800 measured seconds, split evenly. |
| `--clients` | 32 | 1–512 clients per phase. |
| `--hz` | 4 | Target of 1–18 scene requests per client per second. |
| `--spread` | 36 | Distributed placement radius of 2–250 m. |
| `--churn-ms` | Up to 1500 | Reconnect interval of 100–600000 ms. The default is shortened for brief runs. It must fit within a phase. |
| `--sample-ms` | 5000 | Benchmark telemetry every 100–60000 ms. Game process counters are sampled no faster than once per second. |
| `--timeout-ms` | 8000 | Benchmark scene and progress timeouts of 500–30000 ms. |
| `--startup-ms` | 120000 | Deadline of 500–600000 ms for the first complete worker population frame. |
| `--min-npc-clients` | 1 | Minimum number of clients that receive NPC rows in each phase. |

Report rows include `worker-sample`, benchmark start/sample/summary records under `benchmark`, and the final `host-soak-summary`. The benchmark records Node server and driver CPU and memory, traffic, scene RTT, reconnects and stream failures. On Windows, `Get-Process` samples the owned game PID and reports cumulative CPU milliseconds, CPU percent between samples, working set, private bytes and peak working set. One full logical core corresponds to 100%. Missing Windows process counters are recorded while the soak continues.

The wrapper exits nonzero on unexpected worker process death, a worker script error, a missing or stalled population feed, a stalled benchmark report, stream failures, insufficient NPC coverage, or incomplete reconnect churn. Native NPC deaths can occur during ordinary ALife simulation. The worker mailbox does not report whether the private host actor’s death callback prevented an in-game death. The wrapper writes failure context and stops its worker on error or interruption. The short tests use a synthetic producer and the real loopback benchmark without starting Monolith.

## Headless movement soak

Use Node.js 24 or newer. The harness starts the production ZoneM development server in a separate Node process with an in-memory database and a temporary `127.0.0.1` TCP listener. It uses fixture accounts and synthetic clients. It can run alongside other local servers.

```sh
node harness/soak.mjs
node harness/soak.mjs --seconds 14400 --clients 48 --sample-ms 5000 > soak.ndjson
node harness/soak.mjs --seconds 1.2 --clients 6 --sample-ms 250 --churn-ms 200
node --test test/soak.test.mjs
```

| Option | Default | Accepted range |
| --- | ---: | --- |
| `--seconds` | 10 | 0.5–604800 seconds, including fractions |
| `--clients` | 12 | 4–128 |
| `--sample-ms` | 2000 | 100–60000 ms |
| `--churn-ms` | 1500 | 100–60000 ms |
| `--timeout-ms` | 4000 | 500–30000 ms |

Two observers hold their respective maps and send heartbeats. Movers alternate short valid moves and use a mix of full and delta snapshots. A rotating mover leaves one map and rejoins the other with a new session. The source observer must see it leave. The destination observer must see it return, and the mover must receive and acknowledge movement in the new session. The churn pool stays within the observers’ visibility cap in larger runs. Another client pauses reads for 200 ms during churn and must resume decoding. Set `--seconds` longer than `--churn-ms` expressed in seconds to exercise churn.

The harness checks snapshot ordering, unique visible IDs, map isolation, acknowledgements and exact accepted movement positions. Monotonic deadlines cover the first snapshot, snapshot progress, move acknowledgements, pongs, both churn phases and telemetry IPC. An expired deadline, unexpected close or protocol failure exits nonzero. Each client holds one outstanding operation, one bounded frame buffer and one bounded write queue. The driver starts one churn operation at a time and retains counters across samples. At the duration limit it drains outstanding work before closing the sockets and server.

## Verified playtest run

On Windows with Node 24, `node harness/soak.mjs --seconds 240 --clients 64 --sample-ms 10000 --churn-ms 1200` completed 198 map changes with reconnects and 198 paused-reader recoveries. The development server processed 94,989 moves with zero rejections. It averaged 19.93 Hz and sent 306,298 snapshots. One tick took 103.7 ms, exceeding the 50 ms budget. This measures a four-minute synthetic run on one host. Real game rendering and a multi-hour soak remain unverified.

## Telemetry

Each stdout line contains one JSON object. `start` records the report version, ZoneM package version, Node version and run options. `sample` rows stream during the run, and `summary` records the final counters after the drain. Rates in samples cover the interval since the preceding sample or the start of the workload. Summary rates cover the whole workload and drain. The workload follows a fixed ordering. TCP delivery, interval rates and total churn cycles depend on event-loop scheduling.

- `server` reports the production tick counter, effective tick rate, maximum tick cost, overruns, accepted and rejected moves, snapshots, skipped writes, online count and cumulative snapshot bytes. `snapshotBytesPerSec` covers snapshot traffic only.
- `clients` reports bytes read and written across all test sockets, full and delta snapshots, acknowledged moves, pongs, completed map switches, and reader pauses and resumes.
- Both processes report RSS, used JavaScript heap, cumulative user and system CPU time in microseconds, and average CPU percent for the reporting window. A full logical core corresponds to 100%. Redirect stdout for long runs and retain the checkout revision alongside the NDJSON.

This fixture covers headless movement and replication. Briefly pausing a reader exercises receive recovery. The OS may buffer the traffic without forcing a server write skip. The measurements exclude game rendering, public-network jitter, persistent disk I/O and recovery from a server restart.

## Two-hour local host run

On 2026-12-30 a stock Cordon DX11 worker ran on Windows with 64 synthetic connections. The development checkout reported 0.5.0 at startup, with 13fc725 as its most recent commit. Other game tests ran concurrently. The worker took 1,371 telemetry samples during this run. The harness used Node 24.18.0 with `--seconds 7200 --clients 64 --hz 4 --spread 36 --churn-ms 2500 --sample-ms 5000 --timeout-ms 8000 --min-npc-clients 1`.

| One-hour phase | NPC frames | Reconnects | Tick rate | Tick overruns | Max tick | 99th percentile local RTT upper bound |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Crowded | 882,693 | 1,432 | 19.48 Hz | 33 | 396 ms | 100 ms |
| Distributed | 887,368 | 1,434 | 19.85 Hz | 19 | 366 ms | 20 ms |

Both phases finished with 64 connected clients. Neither recorded a stream failure, skipped snapshot or stale source event. The crowded case had stationary peers. The distributed case recorded 2,597 moves. The results cover local protocol replication with native population updates. They do not establish a supported population, frame time on players' PCs, concurrent combat capacity or internet reliability.

### Windows runner timing

Two cold PowerShell processes timed out during the same hosted Windows job. The CI-only checks now allow 15 seconds for startup and CI limits Windows test-file concurrency to two. The firewall check still reads the generated port with `-CheckConfig`. The synthetic process check still requires valid CPU and memory values. Normal worker sampling retains its three-second deadline. Both checks passed locally. A source search for GetProcessTimes and GetProcessMemoryInfo in CoP, xrRazom and Monolith engine and core code found no equivalent Windows CI process sampler. CoP's allocator timing is internal to the process.

## 0.6.5 repeat on December 31

Windows, Node 24.18.0, one disposable native Cordon worker and 64 local synthetic connections. The 7,500-second traffic run passed in 7,527.8 seconds including setup and shutdown. Use the [host runner](../harness/soak.mjs) with `--seconds 7500 --clients 64 --hz 4 --spread 36 --churn-ms 2500 --sample-ms 5000 --timeout-ms 8000` and a new output file. The machine also ran other native trials during part of this run.

| 62.5-minute phase | NPC frames | Reconnects | Tick rate | Overruns | Worst tick | p99 local RTT | Worst local RTT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Crowded | 927,210 | 1,494 | 19.94 Hz | 8 | 265.5 ms | ≤10 ms | 795.9 ms |
| Distributed | 927,842 | 1,494 | 19.94 Hz | 5 | 95.3 ms | ≤10 ms | 657.0 ms |

All 64 peers received NPCs in both phases. Stream failures, stale source events, skipped server snapshots and movement rejections were zero. Both phases had a p95 local RTT at or below 5 ms. Outbound server counters reached 977,304,937 and 1,091,481,135 bytes respectively. The worker's 1,433 process samples peaked at 5.07 GiB private memory and 2.15 GiB resident. The worst-case delays still exceed an interactive frame budget. These results do not measure real combat capacity or external latency.

CoP and pinned Monolith buffer server sends through `xrServer::SendTo_LL`. xrRazom's `xrr_net_health.cpp` maintains a peer latency estimate. ZoneM measures each application reply over its own TCP protocol and samples the worker process separately.
