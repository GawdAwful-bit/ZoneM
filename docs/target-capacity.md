# Native worker target capacity

Use Node 24 on Windows with a stopped disposable ZoneM `Game` source, stock Cordon `level.ai` and `level.cform`, and the verified stock `all.spawn` from the same build. The run directory must be new, outside the source, with an existing parent. Allow space for three separately provisioned workers and their saves. Large stock database archives may be hard-linked by the provisioner and should be treated as immutable.

```powershell
node harness/target-capacity.mjs --live --source 'E:\ZoneM-tests\Game-copy' --root 'E:\ZoneM-tests\target-capacity-run' --geometry .local/geometry13/stock-surface/levels/l01_escape --spawn .local/mapdata8/spawns/all.spawn
```

Substitute your disposable source and new run directory. The default requests separate 8-, 16- and 32-peer runs. Use `--counts 8` for the first native check. `--spacing` sets the minimum horizontal distance in metres between peers (default 20, allowed 12–60). `--steady-ms` sets the observation window (default 12000, allowed 8000–60000). The runs start from fresh Cordon worlds and use the production connector over local files. Synthetic sessions supply fixed navigation positions. Each run shuts down its own worker through the normal save path. [CLI](../harness/target-capacity.mjs), [worker provisioner](../dedicated/worker.mjs#L87).

## Reading `target-capacity.json`

Each run has its own plan, steady coverage, lifecycle result, and sample timeline in the report. The steady phase refreshes every requested position. It correlates exact fixed positions in `targets.txt` with peer labels and uses matching IDs from freshly written `target-status.txt` frames. Readiness requires a unique native engine ID and reported placement within 0.65 m, allowing for numeric rounding. The table per peer gives publication and status counts, readiness counts, first and last readiness, gaps between readiness observations, engine IDs, and reported errors. Target handles are omitted from the report. The status mailbox has no revision or end marker, so the probe discards partial or mismatched cohorts and does not infer same-revision acceptance from timestamp alone. [Status writer](../dedicated/zonem_host.script#L99), [proxy readiness](../dedicated/zonem_targets.script#L373).

Full coverage requires at least three fresh status samples with all requested peers ready together, spanning at least one second. After the steady window, the probe drops one peer explicitly and stops refreshing a second. It measures when each leaves the published list and when the worker's status follows, and records any peers first published into the freed slots. It then closes the connector with a nonempty published batch on disk and checks that native status clears while that batch's revision stays frozen. Status absence measures publication withdrawal. The clean-save result separately confirms that the worker passed its target, equipment, and callback cleanup gate before committing its final save. [Connector TTL and admission](../src/simulation.mjs#L237), [worker TTL](../dedicated/zonem_host.script#L99), [shutdown save gate](../dedicated/zonem_host.script#L1004).

A run passes only when its own full coverage and lifecycle checks pass. The CLI returns exit code 1 whenever a requested size fails, including the expected stock capacity exclusions. The root report and per-worker files remain available for diagnosis. Enemy acquisition, combat throughput, client performance, and cold restore require separate live scenarios.

## Stock limits and test evidence

| Requested peers | Maximum published in a stock batch | Excluded during steady refresh with no churn |
| ---: | ---: | ---: |
| 8 | 8 | 0 |
| 16 | 8 | 8 |
| 32 | 8 | 24 |

The default connector still publishes eight active handles. Set `npcTargetLimit` in a disposable server's configuration or pass `--limit 32` to this harness to measure more. The connector expires stale entries even when all target slots are taken. The worker accepts at most 32 distinct handles and selects only eligible positions within 2,000 m of the private actor. The matching experimental engine patch also expands its scheduler and bone anchor arrays. Older experimental binaries have only eight scheduler slots. This probe runs without that scheduler. `stockCapObserved` records exclusions at the default limit independently of readiness and cleanup. [Connector](../src/simulation.mjs#L237), [snapshot parser](../dedicated/zonem_host.script#L59), [target manager](../dedicated/zonem_targets.script#L380), [native scheduler slots](../native/worker-mode.mjs#L273).

The read-only plan check on the pinned Cordon geometry and `all.spawn` found 32 positions across 15 game vertices, with a minimum pairwise horizontal distance of 20.31 m and a maximum span of 163.10 m. The offline regression drives the actual connector's leave and expiry paths and the production Lua parser. It also checks that a rotating group of eight can never meet a 16- or 32-peer concurrent requirement. The default native trial admitted eight and excluded the additional eight or 24 as expected. Those two larger trials deliberately failed the full coverage gate.

On Windows with `--counts 16,32 --limit 32`, all 16 distinct native targets were simultaneously ready in 105 observations spanning 10.058 seconds. All 32 were ready in 101 observations spanning 9.580 seconds. Each trial verified explicit removal, expiry of a stale peer and expiry of a frozen batch. The 32-peer run observed the first removal at 278 ms and stale removal at 1,629 ms. Both private workers committed a clean save. Lua regression tests separately routed 32 distinct mock hits. This evidence does not verify 32 live firefights, wide geographic distribution or a supported player count.

## Full mailbox and churn regression

The largest batch from the production serializer is **2,341 bytes**. Each of the 32 rows can contain a 32-character handle, three 12-character signed fixed-point coordinates, three spaces and a newline. A 16-digit revision, `strike-origin 1` and `END` add 37 bytes. That leaves 1,755 bytes under the host's 4,096-byte read limit. The regression passes this exact batch through the production Lua reader and target manager. It rejects oversized and partial future revisions without advancing the scheduler or extending the current batch's lifetime.

The test also passes distinguishable positions through all 32 scheduler slots in publication order and verifies a single commit per revision. With 36 offered sessions, refreshing in reverse order leaves the original 32 admitted. Leaving, going down and going stale open slots for the oldest waiting sessions. A rejoining session waits behind the existing queue and receives a fresh handle. During replacement, the worker keeps the other 30 native IDs and admits the new pair after retirement settles. Scheduler positions can be committed while replacement proxies are still pending. Only ready, owned proxies qualify for light updates. The Lua fixture mocks engine registration and removal and does not claim a native churn latency. Admission remains first-come while sessions stay eligible. A full cohort does not rotate to serve overflow.

The worker now discards cached rows after the 1,600 ms lease or a clock rollback before the acceptance time, while retaining the last accepted revision as a replay fence. Previously, after clearing expired targets, a clock rewind into the old lease could send those same 32 rows back to the target manager. The regression reproduces that withdrawal failure on the old code, verifies that a frozen revision stays retired, and accepts a newer complete publication after cleanup. The serializer, cap, lease and native scheduler are unchanged. [Worker reader and scheduling](../dedicated/zonem_host.script#L59), [connector admission](../src/simulation.mjs#L257).

```powershell
node --test --test-concurrency=1 test/target-capacity.test.mjs test/targets.test.mjs test/target-recovery.test.mjs test/host-combat.test.mjs
```

## Engine references

- CoP PvP ties player objects to match clients. `OnPlayerDisconnect` sends a match event, kills the actor, and allows corpse removal. ZoneM uses connector handles and tests release through its worker save gate. [Original CoP disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L632-L650).
- xrRazom builds scheduling views from registered, present peer dummies and uses the shortest distance across those views. It releases the avatar and prunes peer state on disconnect. ZoneM tests current enrollment through its own host status and retains the last revision when a peer batch expires. [Peer view refresh](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L510-L532), [nearest view](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp#L30), [peer unregister](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L400-L428).
- Pinned Monolith maps native spawn locations through the level cross table and keeps explicit ALife online and offline transitions. The probe supplies the pinned table to the unchanged worker and measures online placement through existing Lua status. [Monolith spawn vertices](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_network_spawn.cpp#L226-L238), [Monolith ALife transitions](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_switch_manager.cpp#L106-L125).

### Per-target light updates

Use --peer-light --counts 32 --limit 32 with the compatible experimental worker. The script appends a light marker to a ready row only after the native schedule accepts the batch and Monolith refreshes that owned object's lighting. The harness separately requires sustained simultaneous coverage of illuminated rows under the normal position and uniqueness rules. Legacy status rows still parse and cannot satisfy this extra check. See the [visual memory comparison](targeting.md#worker-lighting-experiment) for the original CoP and xrRazom paths.

In a fresh Windows Cordon run using the cb5efd1 build, all 32 positions were ready together on 97 observations. All 32 also reported successful light updates together on 84 observations spanning 8,043 ms. Departure, stale input, frozen publication expiry and clean native save passed. This tests scheduling and light computation. It does not measure the number of fights the host can sustain.
