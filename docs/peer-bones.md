# Opt-in peer bone updates

Pass `-zonem_peer_bones` as a separate argument to the patched Monolith
game executable. The process must also have `ZONEM_WORKER_MODE=1` and
`ZONEM_WORKER_PEER_SCHEDULE=1`. Without the argument, the build uses
the original camera pass, including when ordinary peer scheduling
is enabled. The experiment requires a loaded, unpaused level and
the dynamic-drawing flag because it shares the existing bone task.

The current patch copies up to 32 positions (eight in the original trial) from the latest committed peer
schedule for the current level. It ignores empty batches and batches
older than 1.6 seconds. The scheduler lock is released before the
spatial queries. The existing camera query, frustum, ordering and bone
updates run first. The extra pass queries within 100 metres of each peer
and checks the actual distance because Monolith's `q_sphere` returns a
box broad-phase result. It excludes particles and lights, then deduplicates
kinematics against the camera results and overlapping peers.

The peer candidates use the engine's existing intrusive spatial
references within the same bone task. The pass resolves visuals at the
point of use and retains no peer spatial or visual references across
frames. It uses the normal `CalculateBones(TRUE)` call and the engine's
existing task join.

## Reference decisions

- Original CoP PvP selects the full active object list during a match.
  Its eye, weapon-placement and skeletal-collision paths also call
  `CalculateBones` at the consumer. Use CoP's active list as the existing
  control. Keep Monolith's bone task as the owner of the added work.
  [Match update](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level.cpp#L592-L593) · [Eye bones](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/CustomMonster.cpp#L578-L588) · [Weapon placement](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Weapon.cpp#L129-L139)
- xrRazom adds peer-centered bone candidates to the regular camera
  task and deduplicates candidates. Its unknown-facing policy uses a
  100 m sphere. Adopt that policy for the positions-only ZoneM schedule.
  xrRazom's facing and scoped wedges require more pose data.
  [Peer pass](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrEngine/EngineThreading.cpp#L93-L176) · [Peer view cache](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp#L47-L62)
- Pinned Monolith's scheduled bone pass is camera-centered. Its
  skeletal-collision code documents the risk of acquiring a neighbour's
  skeleton lock inside a bone calculation. Extend the regular task.
  [Bone task](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/EngineThreading.cpp#L74-L144) · [Collision locking](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/xr_collide_form.cpp#L143-L179)

## Run evidence

- `ZoneM worker: peer bone pass participated` appears once after the
  extra pass calls the bone updater for at least one new skeleton.
- `ZoneM worker: peer bones sample anchors=… camera=… added=… duplicates=…`
  records one sampled pass on the first fresh batch and at most once every
  five seconds afterward. `camera` is the original camera candidate count,
  `added` counts extra calls, and `duplicates` counts rejected candidate
  occurrences already covered by the camera or another peer. These counts
  measure calls. Transform freshness and combat results need live evidence.

Use the same checkpoint, cross table and fixed private actor position in
paired trials with the existing peer scheduler. Vary only the engine
argument. In the enabled trial require the participation marker. Compare
stock enemy selection, current visual memory, native shots and correctly
acknowledged hits on each client. Repeat with another checkpoint before
attributing return fire to this change.

~~~powershell
node native/worker-mode.mjs <private-clean-Monolith-checkout>
node --test test/worker-bones.test.mjs test/worker-mode.test.mjs test/native-duel.test.mjs
~~~

The transformer validates the pinned inputs before writing. Start from
a clean private baseline if an earlier worker patch has been applied.
Build and live combat verification remain separate.

## Isolated worker results

The Windows worker build at 5148dc3 ran the same Cordon checkpoint with two targets and peer scheduling in both runs. The first run used the camera bone pass and received three strikes on one target and zero on the other. The second enabled the additional bone pass and received eight and zero. The worker logged seven peer bone samples, including an update with two anchors and 94 additional candidates. The marker check passed but both combat checks failed. Extra skeleton updates alone did not reliably produce independent return fire. Keep them off for live players.

Use a separate clean source without a prior `duel.json` and a new output folder for every run. The report writer refuses to replace a prior result. Two earlier attempts inherited an old report from the source and are excluded.
