# Unattended native creature hit FX trial

Run the official private Cordon mutant trial from a ZoneM checkout on Windows. Supply two separate disposable launcher installs, a current private Windows server package with `WorkerWindow.exe`, and a separate stopped disposable Cordon worker. Both launchers need the updated ZoneM scripts and the experimental Monolith client engine with the creature hit-FX binding. The server package and worker scripts must carry the directional population field. The worker must encounter a live supported stock model from the requested family in Cordon. [Native transform](attachment-hit-fx.md) · [Directional field and capture](creature-hit-fx-flow.md)

```powershell
node harness/playtest.mjs --alpha E:\private\alpha --bravo E:\private\bravo --server E:\private\server --worker E:\private\cordon-worker --native --background --mutant --family tushkano --creature-hit-fx
```

Choose `--family tushkano`, `--family snork`, `--family zombie` or `--family pseudodog`. The first two use stand_fx_ and the latter two use fx_stand_. Both still require the exact section prefix and an audited model path. A stock population without a matching creature cannot pass the test. The family option selects mutant combat and the trial accepts optional `--geometry` with the existing private Cordon geometry path. Run this mode by itself. It uses the standard stock PM shot and existing disposable relocation. It ends combat after the nonlethal proof and uses normal clean client and worker shutdown.

The report records the following for the same selected creature.

- A stock PM fire action acknowledged by the server, a spent round, and a matching applied worker hit command. The newer worker population frame must show one new impact, a validated side and a drop to positive HP.
- A new stock melee state serial on the worker, and over two metres of movement for the worker pose and each visible client replica. The movement samples require the replicas to be within 1.5 metres of the matching worker pose.
- Both current sessions must render the living creature, receive the same impact serial and side, and publish a successful native FX receipt for that model. Each receipt must keep its original local timestamp through at least three advancing client samples and two newer worker frames. The report records the two local timestamps independently.

A lethal hit, a different worker target, a newer impact before the receipt check completes, missing native bindings, or a session change during the proof cannot pass. A missed PM shot can use the existing retry loop. Missing stock movement or melee evidence is a failed trial. On success `report.json` contains `creatureHitFx` with the worker hit and sequence, both receipts, the attack serial and the measured poses. `combat.shots` retains the attempted shot evidence if verification times out.

## Reference and verification

- CoP's `GAME_EVENT_ON_HIT` path broadcasts the hit to the client and `CBaseMonster::HitSignal` selects directional `FX_Play` on the current native motion. The trial follows an actual native PM fire action through worker damage to client presentation. [CoP hit dispatch and native FX](attachment-hit-fx.md#reference-decisions-and-verification)
- xrRazom applies `target->Hit` on the host and forwards the peer hit echo with direction and bone evidence for a living mirror. ZoneM's render-only clients instead confirm the worker serial and side through a receipt produced only when the pinned `PlayFX_Safe` binding allocates a blend. [xrRazom host and mirror callbacks](creature-hit-fx-flow.md#references-and-offline-evidence)
- Monolith supplies the victim-local direction from `CEntity::Hit` to `CBaseMonster::HitSignal`. The harness reads that derived side from the worker. The receipt establishes blend allocation and duplicate suppression over the sampled window. Per-bone movement caused by the additive blend still needs visual or skeletal verification. [Pinned hit path](creature-hit-fx-flow.md#references-and-offline-evidence)

Run `node --test test/creature-hit-fx-live.test.mjs test/creature-hit-fx-flow.test.mjs test/attachment-hit-fx.test.mjs test/creature-clip-coverage.test.mjs` for the offline checks. The first native attempt recorded a real PM shot, but the harness retained the action counter from before relocation and missed the acknowledgement. The counter now resets on each welcome. A second attempt confirmed the debit and then lost the living target. Another stock Cordon population had no qualifying snork.

A stock zombie trial recorded PM consumption, one right-side impact on the host and the same 0.91 HP, visual and impact serial on both clients. Both reported the corresponding right-side native blend and movement was observed. The attack marker was absent, so the combined check timed out. The earlier report did not preserve separate three-sample blend confirmation. Subsequent reports retain standalone blend and motion evidence even if melee is missing. This result does not establish visible per-bone recoil.
