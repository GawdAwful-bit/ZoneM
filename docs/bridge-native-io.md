# Client bridge native mailbox reads

The bridge polls every 40 ms. Stock Lua normally writes actor poses every 100 ms and native inventory and scene requests every 165 ms. A fresh shot can flush sooner, with repeated fire sampled at most once per 100 ms. The dedicated server's usual 20 Hz tick sends player state. It answers NPC scenes on receipt of a scene request, using the latest accepted worker population. The worker publishes every 200 ms, or every 160 ms with fresh combat viewers. The clocked NPC replay tests how those uneven arrivals affect replica transforms. [Compact scene timing](network-timing.md) · [Clocked NPC replay](npc-cadence.md)

On the early polls after accepting a large native report, the bridge now reads up to 80 bytes to check the connection key and sequence. A matching header means the existing bridge already consumed that report. Any other header triggers a full read of the same handle from byte zero, so an in-place rewrite cannot splice an older header onto a newer payload. Small reports and polls at least 100 ms after the last accepted report use the original whole-file read. The bridge checks the file on every active poll and does not use filesystem timestamps to infer changes.

The audit kept actor polling and `world.txt` frame numbers, which Lua uses for freshness, and preserved the owner UI heartbeat's write time. `scene.txt` already skips byte-identical publications. The staged shot-revision bridge keeps whole-file reads on every native poll so its before-read anchor and duplicate-read observations still bound the export window. [Shot transport evidence](shot-timing.md)

## Clocked mailbox result

The offline fixture uses real temporary files, 163 polls spaced 40 ms apart, and 46 native reports with stock-shaped shot, inventory and receipt rows. The report cadence includes regular 165 ms exports, 100 ms fire batches and 55 ms early flushes. Baseline and optimized readers accept all 46 reports at the same clocked polls.

| Measure | Whole-file baseline | Optimized |
| --- | ---: | ---: |
| Whole-file reads | 163 | 82 |
| Header reads | 0 | 88 |
| Bytes returned to Node during reads | 90,702 | 52,677 |

The replay removed 42% of the bytes returned and added seven read calls when an early report needed both the header and full read. These are logical file reads over a synthetic clock. Windows may serve the bytes from cache, so the result does not establish a reduction in physical disk operations, wall-clock latency or in-game stalls.

## Reference decisions

- In CoP, `CLevel::ClientSend` exports local movement and `CLevel::ClientReceive` imports `M_UPDATE_OBJECTS` and updates interpolation timing. Pinned Monolith retains those paths. ZoneM keeps its own independent movement and scene timing because the dedicated worker and replica are separate processes. [CoP and pinned Monolith paths](network-timing.md#reference-decisions)
- xrRazom sends timed player state from `xrr_player_sync` and unreliable `ALIFE_NPC_STATE_BULK` from the authoritative host. `xrr_apply_npc_state_bulk` rejects duplicate ticks before applying mirror state. ZoneM can recognize an already-consumed local report without changing sample clocks or the ordered TCP compact scene dictionary. [xrRazom player sync](shot-timing.md#reference-decisions) · [NPC sender and mirror](npc-cadence.md#reference-decisions)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/bridge-native-io.mjs
node --test --test-concurrency=1 test/bridge-native-io.test.mjs test/npc-cadence.test.mjs test/shot-revision-probe.test.mjs test/shot-revision-live.test.mjs
```
