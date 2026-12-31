# Headless loopback soak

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
