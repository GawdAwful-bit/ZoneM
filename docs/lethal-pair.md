# Rendered two-player lethal burst

`harness/lethal-pair.mjs` is an extension for the Windows packaged playtest. It needs two disposable rendered Cordon clients, a private worker, and a fresh character world. It uses the existing launcher controls and lets the caller own startup, staging and shutdown.

## Run the paired test

```powershell
node harness/playtest.mjs --native --background --lethal-pair --worker CLEAN_GAME --geometry CORDON_GEOMETRY --spawn ALL_SPAWN --alpha DISPOSABLE_ALPHA --bravo DISPOSABLE_BRAVO --server SERVER_PACKAGE
```

The harness provisions an isolated worker and automatically performs the wiring below. Use complete client packages and the matching stock level graph. The harness changes only the two disposable characters' positions. It leaves the native population and health unchanged except through ordinary combat.

## Windows evidence

The first run issued the final two inputs in the same turn but measured 138 ms between server admissions. The paired runner now allows the last calibration shot to settle and waits for overlapping input windows in both real games. The actor report interval, production networking and 100 ms admission limit are unchanged.

The repeat passed 77 checks with 1.037 ms between admissions. Alpha's PM went from six rounds to five, Bravo's from seven to six. The worker returned `hit` and `none` for the final pair, with one lethal callback attributed to Alpha and one corpse in both games. Both players inspected the same stock item independently. Alpha received one stalker patch and Bravo's claim was declined. SQLite confirmed one acknowledged receipt. These two local clients establish concurrent intents and a single death. They do not establish internet timing or a double application of lethal damage.

## Playtest wiring

1. Provision a fresh worker in the playtest's private run directory. Call `stageLethalPairObserver(workerGame, { disposable: true })` before `startWorker`. The helper stages the existing read-only native observer. Start the worker with the stock Cordon cross table and the normal NPC target support. Connect with `npcCombat: true` so each shot can be attributed to its own native proxy.
2. Wrap the connector once with `const audit = observeLethalPairSimulation(connector)` and pass `audit.simulation` to the existing private playtest server. Reuse that wrapper if staging reopens the listener. Start both launcher clients in replica mode with `test.flag` enabled, authenticated as `alpha` and `bravo`. Enable the native bridge and renderer observations used by `--native --combat`.
3. Load the matching Cordon `geometry`. Use the private worker mailbox with `const discover = createLethalPairDiscovery(worker.dir, geometry, optionalStockSection)`. After population is ready, poll `discover` until it returns a plan. The helper requires successive population frames and two stock graph lanes. Prefer an ordinary stationary stalker without a story ID. Enter this branch before the existing combat and loot probes so their item transfers cannot satisfy the new gates.
4. Supply the current playtest client objects and `replicas(c)` parser. Supply a `stage({ phase, target, lanes, signal })` callback. In `shoot`, place the two disposable characters at their respective `lanes` through the existing private checkpoint and reconnect flow. Reuse the same worker, world and player character IDs. In `loot`, if requested, place only the players at reachable graph nodes with a clear line to the current corpse and within 2.35 metres. `planCorpseApproach` in `lethal-live.mjs` can select candidate nodes. Wait for the clients, renderer and bridge to publish their new locations before returning. Honor `signal` in the staging callback. The observer helper and runner require fresh test mailbox files.

```js
const pair = {
  disposable: true,
  clients,
  plan,
  geometry,
  stage,
  replicas,
  workerDir: worker.dir,
  dbPath: loadConfig(root).database,
  audit,
  signal,
  report: result.lethalPair = {},
};
await runLethalPair(pair);
```

The client records use the playtest's `id`, `dir`, `actor`, `welcome`, `state`, `native`, `scene`, `render` and `bridge.issue()` values. The call does not start a game or listener by itself. Preserve `result.lethalPair` when writing the parent report on both success and failure. Use a fresh run for retries.

## Evidence and limits

- Each calibration pulls the real PM trigger with `testweapon` after `aimnpc`, waits for the native fire callback and exact one-round decrement, and checks that the opposite client saw the server's shot counter advance. The worker observer must attribute a real HP decrement to the shooter's native proxy. Leave one round per player and require a positive target HP at or below both measured losses. This estimate cannot predict armour, healing or movement changes between shots.
- Issue both fire commands in one turn. Require command issue skew of at most 10 ms and production scene admission skew of at most 100 ms. Both production traces must select the same lifetime. Require two distinct native commands, attributed terminal health and one stock death callback. Both rendered clients must contain the same dead attachment and scene row, with local AI disabled. Query the production PM ledger for both final magazine debits. The second worker reply may reject an already dead target. A run where the death snapshot fences the second command fails the two-command gate.
- Both rendered clients must display the stock body-search prompt. Each opens its own existing dialog with `lootbody`, selects the same stock token and waits on `loot-wait.txt`. Match both list revisions to distinct native inspect replies before releasing the two claims together. Require one accepted claim, one rejection, one exact native item removed from the corpse, and one native client stock increase of the expected quantity. Verify the winner's single acknowledged SQLite receipt and matching inventory lot. The client dialogue and inventory application are the production paths.

The wrapper has a 150-second budget per trial. Game-frame cadence can split native admissions despite nearly simultaneous bridge commands. The harness reports observed skew and fails that trial. It uses stock callbacks, ordinary line-of-sight and the existing mailbox. It does not invoke direct damage, stock creation or host-side loot grants. A Windows run still needs the playtest hook, two renderer-enabled game processes and the worker. Sealed receipt restart is a separate test. [Managed controller-only lethal probe](lethal-live.md).

## Reference decisions

CoP PvP's `GE_HIT` flows through `GAME_EVENT_ON_HIT` before authoritative hit handling and broadcast. Its client `ActorInput` opens the stock body interface after a confirmed death. The extension therefore checks engine firing, authoritative admission and a rendered dead state independently before opening the dialog. [CoP server dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L131) and [CoP client interaction](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/ActorInput.cpp#L412).

xrRazom binds a peer's hit to its host avatar and checks the target HP and hit memory before echoing an applied hit. Its peer requests corpse contents separately. ZoneM uses each peer's native proxy for the hit and its own scene body revision for the independent inventory check. [xrRazom NPC hit handler](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L121) and [xrRazom container path](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_container_sync.cpp#L474).

Pinned Monolith `CScriptGameObject::Hit` queues a native hit event. Stock Anomaly emits `actor_on_weapon_fired` and the `xr_motivator` hit and death callbacks. The paired probe uses the existing ZoneM fire test's bound input pulse and the shared worker observer. The production worker response alone does not establish death. [Monolith hit binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object2.cpp#L206) and [existing native evidence](lethal-live.md#reference-decisions).

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node --test test/lethal-pair.test.mjs
```

The offline fixtures exercise the launch guard, authoritative evidence checks and the paired controller flow with simulated bridge, worker and renderer events. The fixture writes real SQLite loadouts, receipt and inventory state. This evidence covers the orchestration and rejection gates. It does not establish native DX11 timing or animations.

## Publication timing and approach after a death

CoP and pinned Monolith create the hit event at bullet contact in Level_bullet_manager_firetrace.cpp. xrRazom handles peer contact messages separately from movement through xrr_rpc_npc_hit.cpp. ZoneM keeps its server ray and ammunition checks. The client's native weapon callback now schedules the scene on the next actor update instead of waiting for the regular 165 ms inventory poll. Further shots within 100 ms share the next fire sample. Repeated unacknowledged rows alone cannot request early polls. The queue resets on session changes. The actor mailbox and bridge still run on independent clocks.

In one two-client DX11 attempt, the command issue gap was below 0.01 ms but the server received the shots 129.1 ms apart. The new client passed the same 100 ms gate at 50.93 ms and the worker recorded one death. This is a single comparison, not a latency bound. It stopped at the approach stage. The corpse reference was about 0.64 m above the local AI floor. A second floor search at the approaching actor's foot height now finds separate nodes for both recorded positions on stock Cordon. Both searches use the same radius, floor tolerance, movement clearance, 2.35 m reach and unobstructed line to the body. A subsequent run recorded 1.34 ms admission skew and a single death, but both actors chose the same nearest node. They settled 2.40 m from the body. The paired approach now chooses distinct nodes at least 0.8 m apart and between 0.9 and 1.75 m from the observed body. The server reach rule is unchanged. On the next two-client run the gap was 35.13 ms. The worker processed two commands, one stalker died, both games reached the corpse and the two claims for a single ammo lot produced one verified delivery. [Publication checks](../test/shot-publication.test.mjs) · [Approach checks](../test/lethal-live.test.mjs)
