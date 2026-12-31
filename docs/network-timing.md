# Compact NPC network timing

```powershell
node harness/network-timing.mjs --profile clean
node harness/network-timing.mjs --profile impaired
node --test --test-concurrency=1 test/network-timing.test.mjs test/scene-delta.test.mjs
```

Each run starts the production ZoneM server with an in-memory world and two production bridges on ephemeral `127.0.0.1` ports. Temporary mailbox writers emulate the actor and inventory callbacks at 60 ms and 165 ms. A synthetic stock-shaped population is parsed and queried by the production population module every 240 ms. The harness uses generated fixture accounts and removes the temporary mailbox directories when it exits.

One bridge connects through a TCP relay. The clean profile uses the same relay with no configured delay. The impaired profile cycles through 17–45 ms uplink and 23–75 ms downlink delays and holds both directions for 280 ms during movement. Each direction keeps FIFO ordering, including release after the pause. Both profiles require that the unimpeded observer sees the moving peer at the expected marker in its decoded state and `world.txt`.

The impaired profile then deliberately omits one complete compact scene reply whose following revision is also compact. This is an application-level fault injection. Actual TCP packet loss would be retransmitted or terminate the stream. The next compact revision reaches the production decoder with a gap. The bridge must retry once, negotiate `npcDelta: 1` again, and decode a fresh full revision 1 before the harness proceeds. Both profiles then exercise a pose change, an HP change, an entering NPC, and a departed NPC. They require both bridges to converge to the final entity set in their decoded scenes and `scene.txt` and the observer to converge to the final player position. The relay also checks for compact unchanged references, pose tuples, and full rows within compact replies.

The JSON reports the observation age of distinct player coordinates and NPC samples, the largest gap between decoded NPC scene replies within a connection, and the time from the omitted reply to a decoded fresh baseline. Timing is based on `performance.now()`. The regression budgets are 1,300 ms maximum player or NPC observation age, 1,300 ms maximum scene gap, and 4,500 ms for recovery. They allow for local scheduling variation. These are mailbox and protocol timings with synthetic input. Live rendering, interpolation appearance, engine simulation, and WAN behavior are outside the measurement.

## Sample loopback results

| Profile | Player age p95 / max | NPC age p95 / max | Largest scene gap | Gap recovery | Final convergence |
| --- | ---: | ---: | ---: | ---: | ---: |
| Clean | 95 / 97 ms | 186 / 186 ms | 204 ms | — | 562 ms |
| Impaired | 141 / 306 ms | 465 / 465 ms | 413 ms | 1,233 ms | 569 ms |

In the impaired run, the pause held 14 lines and the omitted revision was 16. The bridge retried once and decoded a new full baseline. Final convergence includes the time needed to generate the last player movement samples after the final NPC snapshot is published.

## Reference decisions

- **Original CoP PvP and pinned Monolith.** `M_UPDATE_OBJECTS` imports the server object batch and updates interpolation timing. `CCustomMonster` accepts newer samples and uses a delayed render clock to choose a bracket or hold the newest state. The regression measures the observation age and gap at the ZoneM bridge, where those arrival characteristics can be seen without asserting how the engine renders them. Both the player and NPC receive paths are exercised. [CoP packet handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp) · [CoP movement](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomMonster.cpp) · [Monolith movement](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp)
- **xrRazom.** `ALIFE_NPC_STATE_BULK` sends an unreliable, tick-stamped per-peer state stream with periodic full state. The mirror rejects duplicate or small reordered ticks and maps the host sample clock to a bounded jitter timeline. ZoneM's compact list instead refers to the immediately preceding ordered TCP scene. The harness preserves order during ordinary impairment and uses a separate injected scene gap to exercise ZoneM's fail-closed decoder and fresh-connection repair. [Host broadcast](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/ai/xrr_ai_broadcast.cpp) · [Mirror receive path](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp)

## Two native clients on 0.6.5

Run `harness/playtest.mjs` on Windows with two disposable launcher installations, the server package and a private worker, adding `--native --lag --contest --compact`. Only this opt-in harness listens to the two authorized loopback TLS connections on the assigned relay port. The observer counts incoming scene lines and independently decodes them without changing either packaged client or the server. It retains counts and test identities. Each connection must receive its own first full revision before any deltas. Both controllers must observe reused rows, changed poses, periodic refreshes and a lower byte count in a sustained session.

The first trace exposed a test race. The harness interrupted a connection after login before it had received a scene. The test now waits for a baseline and delta on both connections before each planned interruption. The original strict final assertion remains.

Using the Windows packages built from `9560ec7`, two simultaneous Monolith clients passed 98 checks with a 60 ms relay delay and 128 KiB/s limit. Both recovered the original characters after transport loss and server restart. Across ten authenticated sessions there were 27 full frames, 553 deltas, 3,623 unchanged row references and 756 pose updates. The independent decoder found no errors. Scene lines occupied 210,946 bytes compared with 1,297,702 bytes for those same decoded messages serialized with full rows. This measures JSON scene size only. It excludes TLS overhead, other traffic, real internet jitter and visual frame pacing.

Both games showed the bound search action and acknowledged the same death. Only one character received the contested 9×19 AP item. Both observed a moving host creature and exited normally. See the [loot path](loot.md) and the [reference comparison](#reference-decisions).
