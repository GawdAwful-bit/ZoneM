# Moving-target shot timing

Before the correction, the combat replay reproduced a confirmed PM shot that was on target at the firing sample but produced no worker command after the target crosses the ray. Run it with the controlled clock and synthetic worker mailbox used by the other combat cases.

```powershell
node harness/combat-replay.mjs --scenario moving-target
node --test --test-name-pattern 'moving target|dispatch drops off-ray' test/combat-replay.test.mjs
```

## Reference paths and decisions

- **Original X-Ray PvP.** `CActorMP::net_Export` writes position and server time. `CActorMP::net_Import` rejects older samples and feeds correction and interpolation. `M_CL_UPDATE` imports movement and updates timing. Separately, `CShootingObject::SendHitAllowed` chooses the hit producer according to match control and local ownership. The bullet trace emits `GE_HIT` or `GE_HIT_STATISTIC` for the object and bone it intersected. The server queues `GAME_EVENT_ON_HIT`, processes the actor IDs and match rules, and broadcasts the event. This inspected hit handler consumes a decided hit without rewinding or performing a fresh target selection. In the replay, the captured firing ray stays fixed and each later ZoneM decision is labeled separately. Keep ZoneM's existing host-side target validation because the peer message carries the shot intent. [Actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp) · [Bullet trace](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_bullet_manager_firetrace.cpp) · [Server hit handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp)
- **xrRazom.** `xrr_player_sync` schedules `PLAYER_STATE` at a default 60 ms and includes pose and physics. `CXrrPeerAvatar` feeds native correction and uses an approximately 100 ms interpolation window in its adaptive mode. The shot hook samples the local actor's `g_fireParams` ray. `take_actor_shots` sends a shell count and the last shell's ray, and `apply_actor_shots` uses the supplied ray for avatar replay. Damage between moving peers takes the separate `PEER_ACTOR_HIT` path through the host's friendly-fire gate. For NPCs, the peer's local mirror contact produces `PEER_NPC_HIT` with a target ID, and the host resolves that ID and applies applicable hit rules. The replay uses a fixed ray and timed position updates as separate inputs. ZoneM's NPCs live in a separate worker, so the case keeps the server ray check and does not adopt mirror-authored damage or a peer-supplied victim. [Movement sender](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_player_sync.cpp) · [Avatar](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp) · [Shot replay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp) · [Hit routing](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp)
- **Pinned Monolith.** The actor import and `GAME_EVENT_ON_HIT` handoff are present at the pinned revision. ZoneM's Lua attachment and mailbox path uses different inputs. It does not route an `SHit` event through that native match server. [Actor import](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/actor_mp_client_import.cpp) · [Event handoff](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer_process_event.cpp)

## Baseline before correction

The client's fire callback saves the camera ray for its next scene report. Native scene sampling is gated at 250 ms, and the Node bridge polls the files at 40 ms. The server's shot policy saves the accepted shooter pose at intent arrival and waits for a compatible magazine decrement. On confirmation, `simulation.shoot` picks a victim from the **current** worker population. On the 50 ms connector poll, fresh worker population is ingested before processing the active reply and retracing a queued shot against its original victim. The host Lua samples population at least 200 ms apart, while the client renderer blends NPC positions over 200 ms. The ray, the visible NPC, the server population, and the applied native hit can therefore represent different instants.

The replay models one stalker walking laterally at 2 m/s, 4 m away. The first firing sample centers the NPC on the fixed ray. After 200 ms, the next host snapshot puts it 0.40 m to the side, outside ZoneM's 0.33 m standing-stalker capsule. An active corpse inspection provides a realistic shared mailbox wait. The real scene policy confirms exactly one round in each case.

| Case | Ammo evidence after fire | Inspect reply after fire | Result |
| --- | ---: | ---: | --- |
| Before the crossing is sampled | 0 ms | 100 ms | `hit stalker` dispatched |
| Target crosses before confirmation | 250 ms | 100 ms | Intake trace sends no command |
| Target crosses while the shot is queued | 0 ms | 200 ms | Dispatch retrace sends no command |

These are the original results at f780f81. It observes commands and confirms host snapshots, without claiming a visual hit, native damage, or a measured live miss rate. In particular, `apply_hit` receives a target ID and direction after dispatch. The replay does not model motion between mailbox dispatch and native application, field latency, or Monolith's live hit shapes and animation.

## Server contact at intent arrival

ZoneM now retains the result of its first host trace as both reference games retain their initial contact. The simulation records an explicit miss or a contact scoped to the current worker, NPC identity, story authority and pose. Only the existing ammunition policy can release a pending player shot. No client-selected target or client time is accepted.

Dispatch rejects a different first victim. When the current ray hits nobody, the original victim can move up to 1.2 metres in 350 ms from server receipt. This initial limit covers one 250 ms client sample plus two 50 ms polls. Both endpoints must pass the map obstruction test when geometry is available. The victim must remain alive, visible to the shooter and under the same authority. An expired mailbox item is dropped after 1.5 seconds including magazine confirmation time.

All three rows above now dispatch one command for the original stalker. The original implementation also failed the inverse test, where a miss became a hit on a target that entered the ray after firing. The delayed-shot-guards replay verifies no dispatch for that miss, excess delay, death, a changed section, obstruction at either sample, another nearer target, disappearance and a five-metre jump. [Automated checks](../test/combat-replay.test.mjs)

This corrects delay after the server receives the intent. There is no rewind for earlier network delay or the client's render interpolation. The limits need live measurement and the replay cannot verify damage after dispatch.
