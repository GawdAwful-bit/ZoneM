# Paired NPC reaction probe

The optional harness observes the real `body` child of up to four visible native NPC replicas on each playtest client. It records root position and orientation alongside head, spine and right-hand joint positions in the body's own coordinates. A corpse rolling onto its side can change root orientation while all three local joint positions stay fixed. The probe records those as separate measurements.

## Running the probe

Add `--joints` to the [native paired harness](simulation.md) on fresh disposable clients with `--reactions --family dog`, `--reactions --bandit`, `--death --family dog` or `--death`. The selected NPC must be visible alive to both cameras before firing. Both captures must match the first observed host event, have two active samples and show more than 12 mm of movement in local joint space. A rigid rotation cannot pass. Inspect `combat.joints` and the individual traces beside the playtest report. Use the standalone functions below for controlled multi-target scenarios.

## Paired harness integration

1. Stage `stageNpcReactionLive(gameRoot, { disposable: true })` on **each** newly prepared playtest game before launch and retain both cleanup functions. The helper requires the stock `fsgame.ltx` aliases into the disposable tree and adds one new `zonem_npc_reaction_live.script` per game.
2. Start the normal paired test overlay with its empty `test.flag`. Wait for both replica clients to connect and for the chosen stock NPC IDs to appear alive in the server scene. Call `armNpcReactionLive(client.dir, { disposable: true, ids })` separately on each client's `Game/appdata/zonem` mailbox. Use each returned `read()` to wait until both captures show living baselines for all selected IDs.
3. From **one** paired client's trusted server `scene` messages, collect successive `rows` snapshots in `hostFrames`, starting before the action. Keep `id`, `kind`, `hp`, `impact` and `attack`; omitted event counters are zero. Preserve message boundaries and order. Use the existing trusted playtest controls or actual client input for the scenario. The sidecar never injects combat, equips items, or changes an animation.
4. Poll `verifyNpcReactionLive({ hostFrames, clients: [alpha.read(), bravo.read()], expected })` from the paired harness. Give each expected NPC one `{ id, kind: 'm' | 's', event: 'hit' | 'attack' | 'death' }` entry. An optional `serial` pins the exact host counter when multiple events could qualify. Arm a fresh pair for a new episode. Once the verifier passes or the scenario times out, call both probes' `close()` functions. After both games exit, call the cleanup functions from staging. The bounded trace files remain in the disposable mailboxes for diagnosis.

To check two lethal hits, include two distinct living IDs, request `event: 'death'` for both and set `sameFrameDeaths: true`. It requires both HP transitions on the same delivered host frame and two independent visible client results per ID. The host may batch events, so a common frame proves co-observation at the frame boundary. In-engine execution time and ordering within that frame remain unknown.

The probe reuses the existing test-only `inspect_population()` call for clip, counter and phase. After the regular renderer frame it samples the live body at most every 33 ms, using only the armed IDs and making no second full population scan. Each capture is tied to a bridge generation and stops upon observed disconnect or generation change, after 1,024 frames, or when disarmed. Leave the selected actors visible until the probe finishes. A hidden or culled body cannot provide movement or terminal corpse evidence.

## Evidence and limits

- A nonlethal hit or attack needs an advance in the matching host counter, a living baseline, the expected requested cycle, at least two samples inside its reported duration, at least 1.2 cm of body-local joint displacement during that window, and a return to living gait on both clients. Very short or interrupted cycles and missing sample bones may yield insufficient evidence. The native worker coalesces attack reports, so one `attack` event can represent the beginning of a burst or a melee action. [Worker attack and impact counters](../dedicated/zonem_host.script#L317)
- A death needs a living baseline, a visible `dying` phase, then multiple visible `dead` samples with the body-up vector near horizontal. The report gives local joint travel separately from the body orientation and includes the first terminal root position. The paired gate rejects a fall with only rigid movement. Floor contact, native ragdoll pose parity and attack windup parity with the authority require direct host-world observations. [Renderer death transition and fall](../client/gamedata/scripts/zonem_render.script#L921)
- The extracted stock motion lists verify `critical_hit_torso_0`, `stand_attack_0` and `death_init` on the base dog and flesh, `critical_hit_head_0` on the stock boar, and `norm_critical_hit_torso_0`, `norm_death_0` and weapon-slot torso cycles on stock stalkers. Stock chimera has `jump_attack_0` and `death_init`, plus `head_boss` and `spine_1` in place of the standard head and spine probes. The reviewed pseudodog and chimera OMFs did not establish the default torso hit cycle. Monolith can substitute `idle` when a requested attachment cycle is unavailable. This probe correlates the renderer's requested name with measured pose changes. It cannot read the engine's chosen cycle from the current Lua binding. [Existing real-client results](simulation.md#additional-hit-checks) · [Pinned Monolith attachment playback](../.local/engine9/src/xrGame/script_attachment_manager.cpp#L1387)

## Reference comparison

- CoP PvP `39c7348e42ff94b45c0924d093100af588664268` uses `CCustomMonster::net_Export` and `net_Import` for entity health and transforms. `CEntity::OnEvent` handles `GE_DIE`. The paired probe likewise requires a trusted life-state transition and treats observed pose as separate evidence. [Monster network state](../.local/pvp46/xrGame/CustomMonster.cpp#L266) · [Entity events](../.local/pvp46/xrGame/Entity.cpp#L55)
- xrRazom `8fe4b7aacecf40817bf87e05c1e63d1f57285dcc` has a remote scripted-animation path that resolves `ID_Cycle_Safe` before `PlayCycle` on the native mirror. That path can check clip availability directly. The ZoneM probe uses the existing attachment Lua readout and checks the resulting joint motion to account for the different API. [Mirror cycle lookup](../.local/razom46/src/xrGame/xrRazom/mirror/xrr_mirror_apply.cpp#L871)
- Monolith `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12` exposes `bone_id` and `bone_position` on script attachments. The position is already in world space. The probe checks the missing-bone sentinel and projects the world displacement onto the body basis to factor out its translation and roll. [Lua attachment binding](../.local/engine9/src/xrGame/script_attachment_script.cpp#L68) · [Bone transform implementation](../.local/engine9/src/xrGame/script_attachment_manager.cpp#L1653)

Run the offline tests with `node --test test/npc-reaction-live.test.mjs test/reaction.test.mjs test/replicas.test.mjs test/renderer.test.mjs`. The Lua fixture covers an actual hook call sequence with mocked attachment APIs, missing bones, a translated body, rigid rotation and bridge generation change. A paired native run is still needed for new creature families and simultaneous deaths.

## Paired Windows observations

| Target and event | Active samples per client | Local travel in metres, alpha and bravo |
| --- | --- | --- |
| dog_normal_white hit | 16 | 0.1995 and 0.1998 |
| sim_default_bandit_1 hit | 16 | 0.610 and 0.609 |
| sim_default_stalker_0 death | 33 | 1.593 and 1.593 |
| dog_weak_bulterier death | 12 | 0.169 and 0.143 |

The first blind dog death trial measured less than 0.01 mm of movement in the stock handoff pose. After a new lethal hit the replica plays the stock dog torso impact during the fall and holds the terminal pose. A client first seeing a corpse skips the impact. The repeat passed 83 checks, including both skeletons moving and settling. One separate fresh Cordon world lacked an eligible target and provided no evidence.

CoP routes GE_DIE through xrServer_process_event.cpp. xrRazom's xrr_handle_corpse_pose in xrr_corpse_sync.cpp receives physics poses. ZoneM has render attachments and host hit counters, with no physics pose stream. The pinned Monolith script_attachment_manager.cpp resets an unhandled finished clip, so the terminal cycle uses the existing completion callback. The measurements do not establish agreement with the host's individual ragdoll bones.
