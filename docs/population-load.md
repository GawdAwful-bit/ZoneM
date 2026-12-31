# Cordon host population load

Use Node.js 24 or newer. The benchmark drives the production playtest server and its `scene` protocol on an ephemeral `127.0.0.1` port. A server child process runs `connectSimulation` with the host’s `population-out.txt`. A separate process generates traffic using local fixture accounts and an in-memory database. The benchmark sends no shots, loot or transfer actions. Its server adapter exposes population reads and leaves the worker command queue empty.

## Run against a disposable host

Set `$env:ZONEM_HOST_MAILBOX` to the directory containing the running worker’s `population-out.txt`. Use the worker mailbox directory, where the file sequence keeps advancing.

```powershell
node harness/population-load.mjs --mailbox "$env:ZONEM_HOST_MAILBOX" --scenario hotspot --clients 32 --seconds 30 --min-npc-clients 32
node harness/population-load.mjs --mailbox "$env:ZONEM_HOST_MAILBOX" --scenario distributed --spread 36 --clients 32 --seconds 60 --churn-ms 1500
node harness/population-load.mjs --mailbox "$env:ZONEM_HOST_MAILBOX" --scenario hotspot --clients 64 --seconds 14400 --churn-ms 2500 --sample-ms 5000 > population-load.ndjson
```

Use `--snapshot` with a saved `population-out.txt` to repeat the same NPC positions and state on demand. The harness validates the capture, writes it to its own temporary mailbox with advancing sequence numbers, and removes that mailbox on exit. This measures replication of captured NPC rows with a fixed population. Live mode reads the source mailbox directly. Neither mode writes to the supplied source. Sequence expiry in live mode uses the production population reader’s five-second lease. The report distinguishes `live` from `snapshot`.

```powershell
node harness/population-load.mjs --snapshot "E:/path/to/captured/population-out.txt" --clients 8 --seconds 10
node --test test/population-load.test.mjs test/population.test.mjs test/simulation.test.mjs
```

| Option | Default | Range or behavior |
| --- | ---: | --- |
| `--scenario` | `hotspot` | Two normal Rookie Village spawns share a hotspot. `distributed` walks clients using valid moves to a deterministic pattern around the spawn centre before measurement. |
| `--spread` | 36 | Distributed radius in metres, 2–250. The clients remain at their assigned points during measurement. |
| `--clients` | 16 | 1–512 clients. |
| `--seconds` | 10 | 0.5–604800 seconds of traffic, plus setup and drain. |
| `--hz` | 4 | Target of 1–18 scene requests per second per client. Only one request per client is in flight. |
| `--churn-ms` | 0 | Zero disables churn. 100–600000 schedules one rotating reconnect at a time during measurement. |
| `--offline-ms` | 150 | 100–5000 ms offline after both the clean TCP close and the server's departure acknowledgement. |
| `--sample-ms` | 2000 | 100–60000 ms between live report rows. |
| `--timeout-ms` | 8000 | 500–30000 ms for snapshot progress, joining, request responses and measurement IPC. |
| `--min-npc-clients` | 1 | Require this many distinct clients to receive at least one nonempty NPC scene. A wide distributed run can place clients beyond every NPC’s interest region. |

## Read the NDJSON report

- `start` records the ZoneM and Node versions, build, source mode and options. `sample` rows show live totals, effective server tick rate, rejections, frame skips, and server and driver process CPU, RSS and JavaScript heap. CPU percent is relative to one logical core. The final `summary` has `ok` and one `perClient` record per fixture account. The process memory and CPU fields cover the benchmark processes. The independently running game worker is outside those counters.
- `perClient` includes measured placement, total application bytes read and written, scene response bytes, ordinary player snapshots, actual NPC-bearing frames and rows, reconnects, and stream failures. Traffic totals include setup and drain. Per-client memory counters are peak receive framing and socket write-queue bytes. Per-client CPU counters attribute user and system CPU during synchronous receive handling, including scene validation and player snapshot decoding. Process telemetry includes the rest of the driver’s work.
- Scene round-trip time starts when the fixture sends a `scene` request and ends when it decodes the reply. It measures transport, scheduling and server scene work for an already observed population. A bounded histogram supplies percentile upper bounds. The report also includes the measured mean and maximum. This latency does not measure the time from a native AI event to the host snapshot.

An unexpected close, missing frames, a stale population feed, or insufficient NPC-bearing clients yields a nonzero exit and a failure summary when reporting is available. The harness exercises Cordon’s NPC replication and player transport. It does not launch games, measure rendering, or change a host NPC’s state.

During churn, the client drains its outstanding scene request, sends a TCP FIN, and reads through the peer's EOF. The benchmark server separately confirms the old player ID was removed. The offline delay starts after both confirmations. `gracefulCloses` counts those handshakes, while `reconnects` counts the replacement session's first scene. A missing confirmation or a rejected rejoin remains a stream failure.

## Windows loopback smoke test

On 2026-12-30, 32 synthetic clients shared a hotspot for 25 seconds while a disposable Monolith host supplied live Cordon population updates. The two-client game harness was starting on the same machine. Each synthetic client received 97 NPC frames with up to nine rows per frame. The listener averaged 19.99 ticks/s with a 2.324 ms maximum tick, zero overruns, no stale source events and zero stream failures. The driver measured 13,263,313 received bytes across all clients and a 2 ms upper bound for p95 scene round trips.

This checks distribution of the live population. These synthetic clients did not run renderers or drive combat. The server process metrics exclude Monolith. Repeat with a disposable live mailbox and the flags `--scenario hotspot --clients 32 --seconds 25 --min-npc-clients 32`.
