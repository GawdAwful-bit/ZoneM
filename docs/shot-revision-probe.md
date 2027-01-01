# Disposable live shot revision probe

This probe records the last two authoritative NPC snapshots applied by one enrolled client when its existing native weapon callback queues a shot. It relates the pair to arrival of the same shot intent at the server. It never supplies a target or a timing argument to production damage. The [offline revision replay](shot-revisions.md) can inform a later validation experiment once live traces establish usable timing bounds.

## Where the number travels

1. The authenticated playtest join negotiates `npcDelta`. `scenePacket` numbers each reply per player. `sceneDecoder` checks the compact chain and reconstructs the complete NPC rows. The decoder removes `npcRev` and preserves other scene fields. An unapplied packet can still serve as a network delta baseline. [Server join and scene path](../src/server.mjs), [compact codec](../src/replication.mjs), [session](../client/session.mjs).
2. The optional server adapter adds `shotReceipt: [npcRev, token]` to each enrolled reply. The token is a random 128-bit value scoped to that player object and scene epoch. The bridge carries both values in a `zr` line inside the same atomic `scene.txt` publication as the decoded poses. The probe records a publication only after rename succeeds. The bridge can decode several replies and publish only the newest. [Bridge `receive`, `resetScene` and `nativePoll`](../client/bridge.mjs).
3. The Lua adapter advances its applied sequence after `zonem_render.accept_population` returns on the existing native scene path. Stock synchronization can defer that call. Each distinct receipt advances the application ordinal once. The shot callback captures both ordinals immediately after allocating the ordinary action sequence. The next `native.txt` export carries up to two `zra` application records and a `zrs` record for each queued shot with a pair. `zrx` marks a discontinuity. The bridge removes these lines before the stock parser or stash adapter and forwards the original scene message. [Client `native_step`, `scene_reset` and `on_actor_weapon_fired` registration](../client/gamedata/scripts/zonem.script).
4. The trusted local bridge checks the receipt against the server issue and actual publication order. It pairs the native export sequence and action sequence with its normal shot intent. The server audit matches that export and intent after the production scene update returns a frame. A successful audit describes the evidence for the shot intent. Production ammo, aim, victim selection and worker dispatch determine the gameplay outcome independently. [Probe adapters](../harness/shot-revision-probe.mjs).

## Paired game test

Use separate stopped test installations and the same compatible server and client builds as the [paired lethal trial](lethal-pair.md).

```powershell
node harness/playtest.mjs --native --background --lethal-pair --shot-revisions --worker CLEAN_GAME --geometry CORDON_GEOMETRY --spawn ALL_SPAWN --alpha DISPOSABLE_ALPHA --bravo DISPOSABLE_BRAVO --server SERVER_PACKAGE
```

The harness provisions a fresh Alpha game and instruments the matching copy of its launcher payload, both controllers and the private server in the report directory. The source profile, invites and appdata stay behind. Bravo uses the ordinary test path. The check requires the contested kill and item transfer and at least one matching revision pair for Alpha. Inspect `shotRevisions` in the private report for rejected observations too. This measures ingestion in Lua. Rendering and the point of impact require separate evidence.

## Disposable integration

Generate overlay sources from the checkout used to build the disposable playtest. The stage directory must be fresh. The stager fails if a production anchor is absent or ambiguous.

```powershell
node harness/shot-revision-probe.mjs --stage E:\ZoneM\.local\shot-revision-overlay
node --test --test-concurrency=1 test/shot-revision-probe.test.mjs test/shot-revisions.test.mjs
```

The stager creates three files and exits. In a private playtest runner, create both adapters in the same Node process so all timing uses one monotonic clock.

```js
const probe = createShotRevisionProbe({ disposable: true, playerId: shooter.id });
const serverOption = { shotRevisionProbe: probe.server };
const bridgeOption = { shotRevisionProbe: probe.client };
// Capture after the trial. Match seq to the native shot the controller observed.
const observations = probe.results();
```

1. Put the staged `src/server.mjs` in the copied server root, before importing its dedicated entrypoint. In the copied dedicated `run(directory, options)`, forward `serverOption.shotRevisionProbe` through the `startServer` options. `harness/playtest.mjs` already imports and runs the copied dedicated entrypoint in-process. Keep the private server on loopback using the existing authenticated playtest setup.
2. Put the staged `client/bridge.mjs` in the enrolled shooter's copied `payload/client/bridge.mjs`. Thread the option from that controller's `play` options through `playSession` and `launchSession` into `startBridge`'s third argument. Equivalent injection is possible when a test controller owns the bridge directly. Put the same staged `zonem.script` in the shooter's copied `payload/client/gamedata/scripts/` and `Game/gamedata/scripts/` before launch. The launcher verifies the payload and installed script match. When a disposable package also verifies a generated payload manifest, build the overlay into that package before generating its manifest. Never install it into a stock or active game.
3. After the enrolled client has applied two scenes, fire with the normal native callback. Compare the matching `probe.results()` row to the controller's ordinary native action event. Record rejected rows and missing rows as missing evidence. `probe.snapshot(rev, epoch)` exposes immutable server-issued NPC rows while they remain in the active ledger. Preserve just the needed rows during the trial if a later replay needs them. The probe records no raw token or ray in its report.

## Bounds and interpretation

- Both ends retain at most 32 recent revisions or observations per ledger. A scene carries one two-field receipt. The mailbox adds at most two application lines and six shot lines. The probe retains the last 256 audit rows and preserves the stock mailbox parse limit after stripping the sideband.
- `observer.diagnostics()` retains counts for the last eight local bridge generations. Compare `sceneReplies`, `missingReceipts` and `verifiedReceipts` with `nativeShots` and `serverAudits` to identify an uninstrumented reconnect. `anchor` records the verified first application and how many publications preceded it. `firstApplicationFailure` captures the first failed application check with only sequence numbers. `acceptedPairs`, `productionCaptures`, `matchedCaptures` and `comparisons` distinguish a valid pair from a missing capture or correlation failure. Generations are shown by ordinal. The report omits generation keys, tokens, rays and poses.
- A new welcome or zone reset gives Lua a fresh application counter. A verified publication carrying Lua ordinal 1 can anchor that generation even if earlier publications were overwritten before Lua applied them. The controller still requires a contiguous native export sequence starting at 1, an authentic receipt and a confirmed publication. A scene published without a verified receipt makes the generation ineligible. The scene-less bootstrap is allowed.
- After anchoring, each application must match the next distinct verified publication. Issued revisions never published by the bridge can be skipped. A missing published revision, overwritten native export, invalid token, regressed ordinal or unexplained reset breaks the chain for that generation. A shot still requires the exact pair of consecutive applied snapshots captured by the callback. A replayed intent does not yield another audit row. The probe rejects a changed ray or native export sequence and a newly reported shot that cites a pair older than the last complete native observation.
- `applications` bounds each completed Lua application between the bridge's pre-rename timestamp and its first confirming read. `fireWindowMs` spans from before publication of the newer snapshot to the read that first exposed the queued shot. `nativeExportWindowMs` bounds file visibility using the previous read start and current read completion. The callback may precede that export window. All clocks are observations from one trusted controller. No clock or pose is taken from the readback metadata. The probe rejects a fire window wider than 350 ms or evidence whose older receipt was issued more than 650 ms ago at ingress.
- Renderer acceptance is an application boundary for the NPC ingest call. It does not establish display time, interpolated hitboxes, exact callback time or worker sample age. The experiment trusts its own disposable bridge, Lua and local mailbox. Possession of a receipt by an ordinary remote client would not prove application. A failed generation cannot re-anchor. The initial-anchor change has focused offline coverage and still requires a native rerun.

## Reference decisions

- CoP `CActorMP::net_Import` rejects reordered state, replaces a duplicate and limits the correction queue to five samples. The match handles `GAME_EVENT_ON_HIT` separately. ZoneM likewise separates scene evidence from shot resolution and scopes its bounded history to a match connection and scene epoch. [CoP actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L147), [CoP hit path](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757).
- xrRazom drops duplicate or reordered mirror ticks and estimates a presentation offset from host time. Its host `PEER_NPC_HIT` handler separately verifies the sender before using a peer-named NPC. ZoneM uses the existing compact scene sequence and records the local mailbox boundary because TCP order alone cannot distinguish issued, published and applied snapshots. ZoneM keeps its own ray-based target selection. [xrRazom bulk mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L647), [xrRazom peer hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L115).
- Pinned Monolith selects two movement samples against a delayed network clock and generates native hit events from actual bullet contact. ZoneM's replicas receive a scene through Lua and interpolate independently, so the probe observes the Lua NPC application and existing native shot callback. It keeps a timing interval until a separate experiment can reconstruct the renderer over that interval. [Monolith correction samples](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L481), [Monolith bullet contact](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_bullet_manager_firetrace.cpp#L354).
