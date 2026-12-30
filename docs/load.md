# Synthetic server load

Run with Node.js 24 from the repository root.

```sh
node harness/load.mjs
node harness/load.mjs --players 256 --seconds 30 --scenario hotspot --hz 10 --timeout 20 > load-report.json
```

Defaults are 128 players, 10 seconds, 10 moves per second, the `distributed` scenario, and a 15-second timeout for startup, welcome, acknowledgment drain, and shutdown. The server runs in a separate child process with an in-memory database and random credentials. Positions and movement are deterministic.

`distributed` puts bots on both `l01_escape` and `l02_garbage` with overlapping positions. `hotspot` clusters all bots on one level and checks the 48-player cap after a 500 ms settling period. The harness checks each bot for snapshots, self visibility, nearby peers, level isolation, distance, increasing ticks, acknowledgment progress, and self position at the acknowledged move. Errors and unexpected disconnects cause a nonzero exit.

Standard output is a JSON report. It includes movement-to-acknowledgment latency percentiles and each bot's snapshot interval percentiles measured during the load window, plus server statistics and up to 100 error messages. Latency samples are taken when an acknowledgment advances, so skipped sequence numbers do not produce samples. The reported aggregate snapshot rate includes setup and drain and is approximate. Nearest-player ordering is not checked.

## Initial loopback measurements

On Windows with Node 24.18.0, 256 synthetic clients moved at 10 Hz for 15 seconds. Each run accepted all 38,400 moves and produced 76,800 received snapshots. Server byte counts cover the full server lifetime including setup and drain. Use `--full` to disable deltas for comparison.

| Scenario | Encoding | State bytes | p95 move acknowledgement | Peak server tick work |
| --- | --- | ---: | ---: | ---: |
| Distributed | Full | 233,212,221 | 33.39 ms | 10.06 ms |
| Distributed | Delta | 52,456,819 | 37.09 ms | 15.57 ms |
| Hotspot | Full | 278,351,785 | 68.90 ms | 15.21 ms |
| Hotspot | Delta | 77,484,552 | 72.99 ms | 21.18 ms |

Reduced traffic cost extra CPU in these short samples. Each bot alternates positions one centimetre apart. These runs exercise replication over loopback, with no real AI, rendering, Internet conditions, combat, or gameplay writes. They do not establish a playable population limit.
