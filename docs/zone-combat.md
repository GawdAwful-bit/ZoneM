# Two-zone combat transfer probe

```powershell
node harness/zone-combat.mjs
node --test --test-concurrency=1 test/zone-combat.test.mjs test/travel.test.mjs test/host-combat.test.mjs test/target-recovery.test.mjs
```

The CLI runs a disposable deterministic fixture. It opens a real loopback TCP server, two production client sessions, a temporary SQLite world, and two production simulation connectors. The fixture publishes synthetic worker files with controlled strike order. It uses production `travel`, the default Cordon–Garbage resolver, and the zone manager. Both worker populations use NPC ID 77 with distinct sections. All sockets, connectors and files belong to the fixture.

## Fixture assertions

- **Target cleanup.** Successful and failed transfers retire the traveller's previous key. The observer keeps its Cordon key and sees the traveller leave and return. Disconnect retires the Garbage key, rejoin creates a fresh key, and both target keys disappear during final cleanup.
- **Cross-zone strikes.** Exact late attack files copied to the other fixture worker fail to reach the traveller. An origin strike and a destination strike share sequence 2 and have different sources. Destination scenes contain the destination NPC and hit, acknowledgements prevent replay, and the origin observer receives none of the traveller's hits.
- **Failure rollback.** An injected Garbage worker start failure and an injected Cordon return readiness failure each preserve the source level and accepted position. The source starts a fresh combat session. Queued damage from the retired target does not follow it.
- **Garbage rejoin and restart.** An accepted movement changes the checkpoint before disconnect. A new TCP connection and a different `run` restore the exact Garbage coordinates and existing world and character IDs. The fixture also stops the server and connectors, opens a new server against the saved database, and reconnects both clients. The reopened Garbage connector publishes a newer target revision, ignores the retained old attack file and delivers a new strike before the traveller returns.

## Use with disposable native workers

The caller provisions and owns two independent workers and a private dedicated server, all on the same machine. Set `npcCombat=true`, configure `simulationGame` and `garbageGame`, allow at least two resident workers, and keep persistent characters enabled. Precheckpoint two private accounts at the positions exported as `zoneCombatSpawns`. Keep ordinary playtest clients disconnected during the probe. Supply the generated account profiles and the workers' `appdata/zonem` paths from that private run.

```js
import { runZoneCombat, zoneCombatSpawns } from './zone-combat.mjs';

// On the new private database, checkpoint scout and lookout at
// zoneCombatSpawns.traveller and zoneCombatSpawns.observer before startup.
const result = await runZoneCombat({
  server: host.server,
  profiles: { traveller: scoutInvite, observer: lookoutInvite },
  workerDirs: { l01_escape: cordonMailbox, l02_garbage: garbageMailbox },
  disposable: true, signal,
  transferTimeoutMs: 150_000, hitTimeoutMs: 30_000,
});
```

`runZoneCombat` reads complete target and attack frames and checks each delivered strike against the current worker and target key. Both workers need a native hostile that can attack the combat target near the crossing. `onVisit({ phase, level, pose, signal })` is an optional hook for a caller's existing disposable encounter setup. It can return `{ seq, source }` when the caller has a specific hit to verify. The live probe uses native worker attacks and does not inject mailbox frames. A prepared synthetic client consumes the wire hit and acknowledges it. Native damage application to a real client actor remains a separate check.

The basic live probe includes transfer, Garbage reconnect and return. Enable `rollback` only when the caller can arrange one controlled destination failure in each direction. An optional `restartServer({ server, signal })` stops the old private server, starts its replacement with the same database and workers, and returns the replacement server handle. The worker mailbox paths must remain stable across the restart. The caller owns startup cancellation and teardown for any replacement. The probe sends pings every two seconds through pending transfers and reconnects so cold worker waits can exceed the transport timeout.

The production session can time out after 10 seconds of read silence, so increasing a travel deadline alone cannot cover a cold worker start. The native bridge, probe and current [mixed soak travel path](../harness/mixed-soak.mjs) keep those sessions alive with pings. The dedicated startup can wait 120 seconds for population readiness once the worker starts. The probe's 150-second default also covers the post-arrival snapshot on a cold non-Cordon rejoin.

## Reference decisions and limits

- CoP PvP and pinned Monolith queue `GE_HIT` through `GAME_EVENT_ON_HIT`. `client_Destroy` removes delayed packets from the departing sender and clears delayed game events for its owner entity. The stock change-level request is accepted in the match's server path. ZoneM runs separate workers, so this probe checks old damage at the target-key boundary and validates scene delivery against the new worker's mailbox. [CoP event handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L130) · [CoP disconnect and travel](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp) · [Monolith event handling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_event.cpp#L145) · [Monolith disconnect](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer.cpp#L168)
- xrRazom clears readiness when the host leaves a level, purges queued old-level requests when the new world goes live, and prunes the departing peer from the AI broadcast cache. The host moves the group together. ZoneM's observer remains in Cordon, and the probe checks that the other player's transfer preserves that observer's target. [xrRazom level transitions](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp) · [xrRazom session handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp)
- ZoneM's `scene.transfer` calls the same cleanup as `leave`. `createZones` removes a player's target from resident workers and routes future `defend` calls by accepted level. Timed strikes refer to the target revision active when the hit was captured. A live save can recreate the worker proxy manager while retaining its attack sequence. The connector reserves target revisions on disk across reopening. The probe retains old files across connector restart and separately exercises same-sequence strikes from two workers. [TCP probe](../harness/zone-combat.mjs) · [Combat replay](combat-replay.md) · [Native target recovery tests](../test/target-recovery.test.mjs)

The focused run passed 13 tests. The new TCP fixture covers protocol routing and connector restart. Existing Lua tests cover simulated proxy teardown and stale snapshot fencing. Live hostile acquisition, native proxy release, client actor damage and concurrent two-worker restart still need a disposable game run.

## Preserving an existing combat configuration

The map provisioning tool now keeps the server's current `npcCombat` and `npcTargetLimit` settings. Combat still defaults to off. The managed runtime already starts each worker with its own target connector and reads that level's cross table from the configured stock spawn. The provisioning test adds Garbage to an existing combat-enabled Cordon installation and verifies that the original worker, target limit, and portal path survive. Together the provisioning, combat transfer and target recovery suites passed 14 tests. This does not establish native combat on every level. Use the [live combat probe](zone-combat-live.md) on disposable workers.

CoP and Monolith handle `M_CHANGE_LEVEL` in the match server and `GE_HIT` in the event processor. xrRazom intercepts level changes and handles peer NPC hits against one host level. ZoneM retires the source connector's target key on transfer. No source strike can be carried over by reusing a player's account ID in the other map.
