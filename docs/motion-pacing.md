# Replica motion under burst delivery

```powershell
node harness/motion-pacing.mjs --baseline cb9a446
node --test --test-concurrency=1 test/render-motion.test.mjs test/renderer.test.mjs test/npc-cadence.test.mjs test/pacing-replay.test.mjs
```

The replay runs the production Lua 5.1 renderer for both a stock stalker and a remote player. It drives `frame`, `accept_population`, and `accept` in client update order, then measures the transforms written to mocked attachments. Frames alternate between 11 and 22 ms. The source walks at 1.6 m/s, stops, resumes, turns 90 degrees, and stops again. The four profiles cover regular delivery, jitter, catch-up bursts, and isolated delays. It preserves TCP order and uses the latest pose at each mailbox read, including repeated coordinates. NPC scenes are read at intervals of at least 165 ms and peer poses at intervals of at least 100 ms, as in the production client. The burst trace reaches distinct-pose gaps of 540 ms for the NPC and 325 ms for the player.

The renderer reserves extra confirmed displacement only after observing a late walking sample. NPCs keep their established cadence estimate and use a longer tail for up to 550 ms after a gap of at least 390 ms. The existing 540 ms segment cap still applies. Peers that observe a 145 ms or longer walking gap use a short eased position tail for up to 400 ms. Their position segment ends within 140 ms and yaw keeps its original 100 ms interpolation. Repeated poses do not restart segments. Combat reactions, wound handling, fallback after rejected motion, and discontinuity snaps keep their existing paths. The added tails do not project beyond the latest received pose.

| Trace | Replica | Paused frames | Time below 0.25 m/s | p95 movement lag | Worst pause |
| --- | --- | ---: | ---: | ---: | ---: |
| Burst | NPC | 40 → 31 | 696 → 548 ms | 618 → 618 ms | 247 → 247 ms |
| Burst | Peer | 117 → 91 | 1,920 → 1,813 ms | 287 → 287 ms | 147 → 147 ms |
| Delayed | Peer | 58 → 52 | 1,020 → 946 ms | 246 → 245 ms | 118 → 115 ms |

Every trace preserved or improved p95 walking lag and time to settle within 3 cm of the authored stop. Maximum yaw step was identical and no replica exceeded the latest confirmed pose. Burst peer speed variance fell from 1.910 to 1.875 m²/s². Burst NPC variance rose from 0.522 to 0.534 m²/s², and the delayed NPC trace spent 33 ms longer at low speed. The longest NPC burst pause followed the stationary restart while motion was still waiting for a new pose. The longest peer pause exceeded the available confirmed movement. The renderer holds when that confirmed movement runs out.

Paused frames move by less than 1 mm in the horizontal plane. Lag converts distance behind the scripted walking path into time at 1.6 m/s. Both metrics exclude intentional stops and 320 ms at each leg's start. The low-speed metric distinguishes walking progress from tiny interpolation steps. The baseline is `cb9a446411ece63a9c16fdc6d06d02add95a77`. In-game frame rate, packet and clock behavior across the internet, and animation appearance remain outside this attachment replay.

## Occupied worker cadence

The worker loop already runs at most once per 80 ms. A 200 ms population gate can cost three passes. A current nonempty combat peer list now permits publication on the second pass (160 ms minimum). Empty, stale and paused maps retain the previous gate. The two-second ALife enumeration and the client's 165 ms scene request interval stay unchanged. Actual engine frame times determine the effective cadence.

The 24-case replay uses an 85 ms worker loop, 50 ms simulation poll, 40 ms bridge poll, two one-way base delays (0 and 60 ms), ordered delivery, three phase offsets and the four delay profiles above. Each case drives the real renderer for 10.4 seconds. With the shorter gate the mean number of paused frames fell from 33.71 to 17.63. Mean p95 movement lag fell from 743 to 671 ms. No endpoint was missed or overrun. Average local population publications rose from 41 to 61.67 and the request count stayed at 58. More unique NPC positions can still cost more bytes and CPU. This is a scheduling model. Measure live worker cost, bandwidth and visual lag before release. A separate Lua host test exercised actual transitions between active, empty and stale peer lists.

## Reference decisions

- Original CoP accepts strictly newer `net_update` timestamps. Its monster renderer finds samples around `timeServer() - NET_Latency`, interpolates them, and holds the newest state after the queue runs out. The replay checks forward progress up to the confirmed pose and keeps long gaps bounded by the available samples. [CoP monster interpolation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomMonster.cpp#L465-L525)
- xrRazom's bulk NPC path rejects duplicate and briefly reordered ticks, maps host sample timestamps to the peer clock and slews the jitter margin. ZoneM's Lua renderer sees the mailbox receipt time. It measures gaps between distinct movement samples and briefly changes how those samples are consumed after late delivery. [xrRazom mirror timing](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L643-L712)
- Pinned Monolith uses the timestamp queue and newest-state hold for native monsters. ZoneM replicas use Lua attachment transforms. The renderer test delivers a pistol shot during an extended walking blend and verifies its immediate animation, original position timing, and heading response. [Pinned Monolith interpolation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L475-L545)
