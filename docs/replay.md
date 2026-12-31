# Authoritative movement replay

Run the roadmap milestone 2 replay with Node.js 24 or newer from the repository root.

```sh
node harness/replay.mjs
node harness/replay.mjs --seed 37 --simulation-only
node --test test/replay.test.mjs test/server.test.mjs
```

The CLI writes one versioned JSON report to stdout and exits nonzero on an invariant failure or a failed loopback check. The seed defaults to `1` and accepts a decimal integer from `0` through `4294967295`. Each seed produces the same report on repeated runs of the same code. The default command also starts an in-memory Cordon playtest server on a temporary loopback port and closes it after the check.

## Replay conditions

Each scenario reuses the same 100 input samples at 50 ms intervals. The trace includes a deliberate 80 m jump and a pause around the planned interruption. The simulation runs production movement validation, spatial visibility, snapshot generation and decoding. It settles through tick 120 and drains delayed snapshots after that. A second client observes the mover throughout.

| Scenario | Conditions |
| --- | --- |
| `baseline` | Immediate delivery |
| `jitter` | Seeded 100–350 ms uplink and 100–300 ms downlink delays, with delivery ordered in each direction |
| `loss` | Drop every seventh move and moves 33–36 before sending. Inject duplicate and older sequence numbers. |
| `slow` | Pause writes on ticks 28–37 and accept 16 bytes per tick on ticks 38–47. Resume unrestricted writes on tick 48. |
| `reconnect` | Disconnect on tick 55, discard queued traffic and reconnect on tick 70. Restore the last accepted pose with a fresh sequence and delta baseline. |
| `combined` | Apply jitter, loss, stale inputs, the slow reader and reconnect in one run |

The snapshot sender skips generation while its simulated writer needs drain, matching the production gate before `snapshot()`. Every received frame must decode to its send-time world with monotonic ticks and per-connection acknowledgements. Rejected moves must preserve the authoritative pose and acknowledgement. Each run must end with empty queues and an acknowledged final pose. The observer must see the mover leave and return exactly once in the reconnect scenarios.

## Report fields

- `errorsM.correction` measures the 3D distance between each rejected over-speed input and the authoritative pose at rejection. `errorsM.ackAligned` measures the decoded pose against the input identified by the acknowledgement. Both use samples, RMS, nearest-rank p95 and maximum. `errorsM.replicaLag` uses the same statistics across connected ticks, comparing the current trace target with the newest held snapshot. It includes the deliberate jump and captures latency and stall error.
- `recoveryMs` measures virtual time from reopening the writer or connection to the first decoded snapshot acknowledging an input from that point onward. Combined slow-receiver recovery can span the reconnect if the first connection closes before a fresh acknowledgement arrives. `lifecycle` reports departure, return and the distance between the resumed pose and the observer’s last pre-disconnect pose.
- `traffic.bytes` counts UTF-8 snapshot bytes sent to the mover, including newlines, with frame counts for skips, delivery and disconnect discards. `peakWriterBytes` measures bytes waiting to be written. `peakPendingBytes` counts the total size of all undelivered frames, including partially written frames and frames in transit. `peakUplinkBytes` counts queued serialized movement messages. The assertions cap a frame at 512 bytes, the writer at 767 bytes with a 256-byte high-water mark, pending downlink frames at 4,096 bytes and the movement queue at 1,536 bytes. These budgets cover the two-player simulation fixture.

For seed `1`, all six scenarios finish with zero acknowledgement-aligned error. The slow scenario skips 19 sends and recovers in 50 ms. The combined scenario drops 15 sampled moves, rejects five stale sequences and skips 17 sends. Its peak undelivered snapshot traffic is 914 bytes and its reconnect recovery is 550 ms. Combined slow-receiver recovery takes 1,650 ms across the disconnect.

The live loopback check uses the production server and client session with selected inputs from the same trace. It verifies stale rejection, the wire correction, the observer’s departure and return, and movement after a same-run reconnect with acknowledgement reset. It excludes wall-clock timings from the report. Simulation timings and queue measurements cover the modeled byte transport. The loopback check covers the session protocol and leaves OS socket-buffer sizing, engine prediction, Lua correction placement and large-crowd traffic outside this harness.
