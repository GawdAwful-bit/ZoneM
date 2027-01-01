# Read-only shot revision evaluation

The evaluator compares the server's original intent-time NPC target with several presentations of the last two NPC snapshots the disposable client verified at its weapon callback. It exercises the production Lua population renderer in Wasmoon and the production `trace` over the resulting attachment roots. It runs after the live trial. The diagnostic never participates in shot validation or dispatch.

## Wiring a disposable paired trial

Use the [paired lethal command](shot-revision-probe.md#paired-game-test) with `--shot-evaluation` in place of `--shot-revisions`. Supply a freshly packaged copy of this server and matching clients. The harness enables the base observer, installs the extra hooks privately and requires at least one evaluable observation after both clients and the worker stop. Read `shotRevisionEvaluation` and `shotRevisions` together. A reported abstention is evidence that the comparison was attempted and cannot justify a change in damage.

## Lower-level observer API

Start with the [paired revision probe](shot-revision-probe.md). Its existing mode keeps working. For this comparison, enable the extended probe in both the temporary overlay and the observer instance.

```powershell
node harness/shot-revision-probe.mjs --evaluation --stage E:\ZoneM\.local\shot-revision-evaluation-overlay
node --test --test-concurrency=1 test/shot-revision-probe.test.mjs test/shot-revision-evaluation.test.mjs test/shot-revisions.test.mjs
```

Use the same checkout or package sources that the disposable trial will run. The in-process `stageShotObserver` workflow uses these steps with `evaluation: true`.

1. Build the existing three base overlays using `buildShotRevisionOverlays` against the copied build's sources. Then call `buildShotRevisionEvaluationOverlays({ server: files[0], scene, simulation, zones })` with the original `src/scene.mjs`, `src/simulation.mjs` and `src/zones.mjs` text from that same server package. It returns `[core, scene, simulation, zones]`. Install them as `src/server.mjs`, `src/scene.mjs`, `src/simulation.mjs` and `src/zones.mjs` under the fresh private server root **before** importing the dedicated `run` or opening a worker connection. Use the existing Lua and bridge overlays for the enrolled shooter. The CLI command above generates the equivalent six files directly from this checkout.
2. In the same Node process, use `createShotRevisionProbe({ disposable: true, playerId: shooter.id, evaluation: true })`. Keep forwarding `observer.server` to the dedicated `run` and `observer.client` to the enrolled shooter's launcher. Use the existing authenticated local test path and the same stage-time geometry as production. For a confirmed comparison, enroll an NPC with a verified story or squad authority identity. Ordinary worker IDs without that identity still produce diagnostics and an `unverified-authority` reason.
3. After the trial, pass the original in-process evidence objects and the enrolled client's exact copied `zonem_render.script` source to `evaluateShotRevisions`. Write its result to the private report. A missing row means either no verified shot pair or no matching production capture. `observer.results()` still gives the base receipt audit. The report records the source hash. Never write the evidence objects or temporary overlay sources to a shared report.

```js
import { evaluateShotRevisions } from './shot-revision-evaluation.mjs';

const evidence = observer.evaluationEvidence();
result.shotRevisionEvaluation = evidence.length
  ? await evaluateShotRevisions(evidence, {
      rendererSource: readFileSync(join(shooterCopy, 'Game/gamedata/scripts/zonem_render.script'), 'utf8'),
    })
  : { state: 'no-matching-production-capture' };
```

## What the comparison measures

- The staged scene wrapper records the actual return from `captureShot`, using the stock server pose, existing six camera ray values and original geometry. It returns the same contact object to the magazine policy. `null` is an actual production capture with no target. A shot the policy did not send to `captureShot` has no original target evidence and is excluded. The capture can precede ammo confirmation, worker dispatch, contact revalidation and the worker hit. [Scene policy](../src/scene.mjs), [simulation capture](../src/simulation.mjs).
- A capture is collected only if its native action and ingress match a receipt pair from the trusted local observer. The opt-in ledger keeps at most eight report rows, each with two issued interest sets and one ingress interest set, each capped at 112 NPCs. It stores the existing ray privately and replaces authoritative identity data with per-observation integers. No receipt token, raw authority identity or geometry object is returned in the evaluation report. The evaluator rejects JSON copies, fabricated input objects and ordinary network messages.
- The Wasmoon run seeds a fresh scene with the older snapshot and applies the newer snapshot at the earliest, midpoint and latest separations allowed by the observed timing intervals. It samples the feasible callback ages for each separation at 16 ms steps including both endpoints. Each scenario uses the complete interest set and native stock model allowlist in the production Lua renderer. The probe logs how many sampled rays selected each target or missed, with an example time for each outcome. [Population renderer](../client/gamedata/scripts/zonem_render.script).
- Every rendered sample is traced with and without the production geometry to expose the nearest blocked candidate and any farther replacement. The evaluator reports differing first candidates, live or dead transitions, missing rows, changed renderer identities, changed worker or migration authority, and unknown lifetimes. It also traces the ingress population to check correspondence with the original capture. The comparison is withheld if a check fails. A geometry-free trial can still show sampled candidates, with geometry explicitly unavailable.

## Limits

`agree` and `disagree` describe the sampled pair-only model. Two snapshots do not recover earlier adaptive interpolation state, in-flight animation, exact frame spacing or actual display time. The mock assumes files in the renderer's stock asset allowlist are installed. `trace` tests coarse stock capsules and static cover with the existing camera ray. It does not recreate Monolith's bullet dispersion, ballistic trajectory, native collision bones or dynamic obstacles. An NPC's lifetime can only be compared across the three collected sets, and there is no evidence for unobserved history between them. A reliable decision would need trusted renderer state or a proven envelope over plausible prior states and frame times. The first native comparison should report coverage and withheld cases before testing a gameplay change.

## Diagnosing `no pose` during the revive setup

In the second pre-fix DX11 run, Bravo reached `down: true` and native HP `0.05`. Alpha received Bravo's scene HP of zero, advanced its native sequence from 68 to 85, and still rendered Bravo about 2.2 m away when `aimally` ran. The command wrote `no pose`, and Alpha's animation diagnostic contained only `END`. The bridge and presence stream had delivered the pose. The wound state never reached the renderer.

The staged artifact's `native_step` only iterated `u` food rows. Its `p` peer branch therefore never called `zonem_render.wounded`, which `aid_point` requires before looking up the torso bone. The same source regression was in `6bfd3d6`, before staging. The overlay inserts its application hook after NPC ingestion and preserves the scene row loop. The client fix in `cbc28f3` restores all rows in `native_step` and leaves the narrow matcher in the separate food code. Use a disposable client package rebuilt from that fix. The focused staging test runs the actual stock and instrumented Lua row dispatch against mixed food, peer and receipt rows. Both versions deliver the down and recovery transitions with the fixed source, and the old matcher reproduces their absence. Native verification requires a fresh run.

CoP separates actor import from kill handling. xrRazom similarly applies `PLAYER_DIED` to the authenticated peer avatar separately from sampled health. In pinned Monolith, `CEntity::KillEntity` can return through the single-player `actor_before_death` callback before ordinary death handling. ZoneM intercepts the local knockout and sends a separate peer wound update in the scene mailbox. This is why a visible pose and zero HP at the bridge are insufficient. The scene consumer still needs to apply the wound update. [CoP import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L107), [xrRazom death relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L493), [Monolith death interception](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Entity.cpp#L265).

## Reference decisions and verification

- CoP `CActorMP::net_Import` rejects stale samples and maintains a bounded correction queue. `GAME_EVENT_ON_HIT` separately handles the source and destination and broadcasts the result. ZoneM uses the same separation of observation and resolution. It takes the original target from its server trace and uses replica replay as a comparison. [CoP import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L147), [CoP match handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757).
- xrRazom estimates a presentation offset from host ticks and rejects duplicate or reordered snapshots. The host separately maps the authenticated peer to its proxy and resolves the supplied NPC ID in its current level. ZoneM ties timing to the trusted local bridge and checks per-worker story or squad authority where available. It preserves production's own victim selection. [xrRazom mirror](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L647), [xrRazom NPC hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L115).
- Pinned Monolith brackets delayed presentation with native movement samples and sends `GE_HIT` from the bullet's actual collision. Those are different engine events. The evaluator uses the Lua population renderer for presentation and the existing ZoneM capsule trace for comparison. [Monolith interpolation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/CustomMonster.cpp#L481), [Monolith hit event](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_bullet_manager_firetrace.cpp#L344).
- Focused fixtures cover the unchanged production contact, rejection of copied evidence, a moving replica with an ingress miss, an ambiguous nearer crossing, blocked cover and farther selection, a newly appearing NPC, death, unknown identity, migration and worker replacement. Native results are pending an opt-in disposable run.
