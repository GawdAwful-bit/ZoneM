# Native attachment readback at the weapon callback

Use this opt-in observer in the disposable Alpha/Bravo trial with a managed native target. The prior [shot revision evaluation](shot-revision-evaluation.md) reported 77 passed trial checks and sampled 33 and 25 modeled poses across two verified Alpha callbacks in `playtest-1798819604288`. This observer captures the live engine attachment roots for the same comparison. The prior report contains only the modeled observations.

## Wiring the next run

Add `--shot-render` to the private managed trial. The [paired runner](../harness/playtest.mjs) selects this stager only when requested and requires at least one readback of the actual contested victim. Every measured pair for that victim must agree. If an observation is missing or disagrees, inspect the diagnostic report. Damage remains unchanged.

```js
const { stageShotRenderObserver } = await import('./shot-render-observer.mjs');
shotObserver = stageShotRenderObserver({
  disposable: true,
  evaluation: true,
  source: clients[0].path,
  server: values.server,
  report,
});
```

The wrapper returns the same `out`, `installServer(root)`, `observer.server`, `observer.client`, and `evaluate()` interface. Use the existing controller and bridge wiring so the wrapper's client adapter handles both `strip` and `observe`. Keep Bravo on the ordinary client. The existing report already stores the return value of `evaluate()` under `shotRevisionEvaluation`. This adds a `renderReadback` report field alongside the sampled evaluation.

Run the following command with the disposable Alpha, Bravo, worker and server paths used for the managed-target trial.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/playtest.mjs --native --background --lethal-pair --shot-evaluation --shot-squads --shot-render --worker CLEAN_GAME --geometry CORDON_GEOMETRY --spawn ALL_SPAWN --alpha DISPOSABLE_ALPHA --bravo DISPOSABLE_BRAVO --server SERVER_PACKAGE
```

For each verified pair, the report gives the callback's native frame and game time, the elapsed times since the latest scene application and the Lua renderer update, and the count of repeated applications of the latest receipt. These times all come from the client engine. The revision evaluator retains its existing controller-side bounds on a separate clock. Readback offsets compare the observed root to the **latest authenticated snapshot position**, in metres. `comparison` compares the capsule trace built from live roots to the production selection. `matchedSampledCandidate` records whether the sampled replay included that same selection when its evidence supports a comparison. A sampled miss is a valid candidate. Both agreement and disagreement are meaningful measured results. A withheld result identifies the missing or inconsistent evidence.

## Observation and limits

- The overlay captures only in the actual local player's stock `actor_on_weapon_fired` dispatch, after the existing sender queues the shot and reads its camera ray. It uses that action sequence and the last two scene receipts. It inspects each latest live NPC's existing `zonem_population_*` root and body visibility and reads `root:get_transform().c` as it stands. The Lua renderer's last successful update is recorded independently. Both application and render-update hooks are diagnostic.
- The private Lua sideband shares the native export with its matching action. The enrolled bridge strips all readback rows before production parsing or network forwarding. The adapter requires the enrolled connection, correctly issued and published receipts, a unique corresponding action, and the existing verified revision and production-capture pair. A missing live replica or a roster mismatch withholds the comparison. Worker lifetime changes also withhold conclusions about involved targets. The new report contains counts, timing, offsets and comparison outcomes. Raw coordinates, replica identities and receipt tokens stay in the disposable mailbox and process memory. Treat the existing shot-observer artifact tree as private.
- The comparison reuses the original camera ray, server-side `trace`, trusted geometry, and authenticated snapshot metadata. Only the row translations come from the observed native roots. It measures the CPU-side attachment transform when the weapon callback runs. A render submission can already be queued, and bone animations, occlusion, actual pixels, projectile dispersion and native bullet collision require different observations. The existing sampling evaluator and production combat continue through their original paths.

## Reference decisions

- **CoP PvP.** `CWeaponMagazined::state_Fire` invokes `OnShot` and then runs the local `FireTrace`. `CActorMP::net_Import` separately rejects stale presentation samples and retains a small correction queue. The match server handles and broadcasts the hit event in `game_sv_GameState::ProcessEvent`. This trial likewise captures at the shot callback and keeps the replica comparison outside hit processing. [Weapon fire](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/WeaponMagazined.cpp#L515-L536) · [Actor presentation](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L147-L167) · [Match hit](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757-L774)
- **xrRazom.** A peer avatar installs its own weapon-fired callback after spawning, while mirror snapshots reject reordered ticks and track an offset from the host. The peer NPC hit request is resolved against the authenticated sender's proxy and current host NPC. ZoneM uses its own authenticated revision receipts and stable managed-NPC metadata for comparison, with attachment-only replicas on the observing client. [Avatar callback](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L47-L70) · [Mirror snapshots](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L647-L673) · [Host NPC hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L115-L146)
- **Pinned Monolith and stock Anomaly.** `CWeaponMagazined::OnShot` emits `eOnWeaponFired` on the owner. Stock `bind_stalker_ext.actor_on_weapon_fired` forwards it synchronously. The Lua attachment getter returns the native `renderable.xform` matrix. A level attachment draws from `XFORM()`; parent-level offset recalculation updates that stored transform as the production Lua renderer moves its root. The observer reads it without forcing a transform update. Monolith emits `GE_HIT` separately from bullet collision. [Weapon callback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/WeaponMagazined.cpp#L936-L944) · [Transform getter](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.h#L375) · [Attachment submission](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L413-L430) · [Level root transform](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L828-L855) · [Native hit dispatch](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level_bullet_manager_firetrace.cpp#L344-L364)

The five dedicated checks cover Lua callback-time capture, export limits and chronology, untouched production inputs, visible root and lifetime checks, a deliberate divergence from all sampled targets, and private staging. Live readback is pending. Recheck the pinned references and record the live outcome before updating the roadmap. [Workflow](../AGENTS.md) · [Reference guide](references.md)
