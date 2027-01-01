# Compact-scene startup timeout diagnosis

Both profiles in the original trace stopped at the same 3,000 ms startup gate. That gate runs before the harness requests the first player movement. It needs two decoded NPCs on each bridge plus a pose delta and an unchanged row reference on the relayed connection. The original trace records the gate and total test durations of 3.76 s and 3.73 s. It does not identify which prerequisite was missing.

Using `TEMP` and `TMP` set to `E:\ZoneM\.local\temp98`, the isolated rerun passed both profiles in 2.56 s and 5.48 s. Both passed again alongside the scene delta regressions. A controlled 3.1-second wait on the event loop reproduced the startup gate failure in both profiles. The largest wait-loop gaps were 3,122 ms and 3,119 ms. Each had published only one population sample and neither relay had received a scene request. In one run the event-loop histogram had reported only 33 ms when the deadline callback fired, so the diagnostic includes the gate's own poll gap.

Running the timing and scene-delta files concurrently reproduced both original startup timeouts. The clean relay saw five scene requests and one baseline, with zero scene replies delivered. The impaired relay delivered its baseline and an unchanged-row reference, with zero pose deltas by the deadline. Both servers still had two online players and zero rejected messages. Gate poll gaps reached 426 ms and 391 ms. Server ticks started up to 422 ms and 364 ms late, while their measured work rounded to 1 ms and 0 ms. Fixture writes took up to 61 ms and 90 ms. Together with the isolated passes, this points to harness scheduling and I/O contention during the parallel run. The original trace cannot distinguish CPU scheduling from filesystem delay.

A later serial run also timed out in the clean profile, after passing its baseline and pose/reference gates. The relayed actor started in slot one and took 15 recorded movement steps before the deadline. The first-movement gate is anchored to slot zero, 2.2 metres closer to the gate. Slot one needs 22 steps at 0.12 metres per step, compared with four from slot zero. The wait-loop gap reached 844 ms and the slower fixture write took 162 ms in that run. The impaired profile and the other five tests passed.

The course now starts at Alpha’s actual admitted position after both scene baselines arrive. The first pause remains 0.4 m into a 1.8 m leg and the next marker remains 0.84 m farther. Both admission orders use the same distance and time limits.

Timeouts now include the fixture write and bridge consumption counts, welcome and retry counts, row counts, relay scene progress, and server tick and population cadence. The maximum fixture write duration measures the fixture writes and rename calls. The poll gap, event-loop maximum and tick lateness show where scheduling fell behind. The diagnostic contains no mailbox contents, connection keys, account tokens or file paths. The offline fault test withholds native mailbox reads and verifies that both fixtures keep writing while both bridges report zero native reads and the relay sees zero scene requests. The existing timeout and latency budgets are unchanged.

## Reference behavior

- In CoP, configured clients send updates through `CLevel::net_Update` and `xrServer::Update` runs the server side. `CLevel::ClientReceive` imports `M_UPDATE_OBJECTS`. Pinned Monolith retains those entry points. The harness measures production ZoneM bridge observations and fixture cadence at their respective boundaries. [CoP send and receive](network-timing.md#reference-decisions) · [Pinned Monolith update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network.cpp#L328-L344)
- xrRazom sends `ALIFE_NPC_STATE_BULK` as an unreliable per-peer stream. `xrr_apply_npc_state_bulk` uses a tick-order guard before applying peer samples. ZoneM's compact TCP rows depend on the preceding revision, so the diagnostic counts full frames, pose deltas and row references before comparing that stream with the bridge's decoded rows. [xrRazom sender and mirror](network-timing.md#reference-decisions)

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/network-timing.test.mjs test/scene-delta.test.mjs
```
