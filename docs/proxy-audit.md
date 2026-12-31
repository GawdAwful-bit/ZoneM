# Monolith visual proxy audit

At Monolith `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`, the closest
native precedent is `IKinematics::CopyBonesFrom`. Monolith uses it to
copy the evaluated player skeleton into separate render models for
first-person legs and shadows. ZoneM can reuse that rendering approach
for remote players, stalkers and mutants. The native spawn and update
paths create registered gameplay entities and do not carry a general
stream of evaluated visual poses. [Bone copy](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRender/SkeletonCustom.cpp#L572-L619)
· [Existing renderer consumer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/player_hud_legs.cpp#L159-L191).

## What native replication actually does

| Path | Checked behavior and consequence |
| --- | --- |
| Spawn | `cl_Process_Spawn` creates and reads a CSE, sets `M_SPAWN_OBJECT_LOCAL` when `OnServer()`, and calls `g_sv_Spawn`. The latter creates a real object by section, dispatches that object's `net_Spawn`, invokes spawn-manager callbacks, and can deliver parent ownership events. The gameplay spawn also registers a network ID, loads script binders and can spawn supplies. Reusing it would introduce gameplay objects in a client that already hosts a local single-player session. [Receive and create](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Level_network_spawn.cpp#L10-L61) · [Spawn and ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Level_network_spawn.cpp#L110-L193) · [Registration and binders](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/GameObject.cpp#L478-L516) · [Supplies and script spawn](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/GameObject.cpp#L617-L643). |
| Object update | `M_UPDATE_OBJECTS` resolves a `u16` network ID against the live object list and calls the object's `net_Import`. The stalker and base mutant importers require `Remote()` and ingest health, root or torso orientation, position and graph data. `CCustomMonster` interpolates these records and selects a local animation. These records contain neither authoritative animation blends nor evaluated skin poses. [Dispatch](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Level_network_messages.cpp#L136-L163) · [Object lookup](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/xr_object_list.cpp#L404-L426) · [Stalker import](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/ai/stalker/ai_stalker.cpp#L906-L952) · [Mutant import](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/ai/monsters/basemonster/base_monster_net.cpp#L61-L120) · [Animation selection](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/CustomMonster.cpp#L490-L526). |
| Player state | `CActor::net_Spawn` independently forces locality on the server side, initializes inventory and character physics, and can select the current actor. Its network import includes movement flags and optional physics states. The physics path accesses native sync items and enqueues prediction work. The physics payload is coupled to a character's physics representation. [Actor spawn](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Actor_Network.cpp#L513-L574) · [Actor import](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Actor_Network.cpp#L292-L366) · [Physics import](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Actor_Network.cpp#L421-L454) · [Prediction queue](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Actor_Network.cpp#L499-L511). |
| AI and ALife | A remote stalker skips the local `Think()` branch, but still executes other scheduled work. Stalker spawn expects AI graphs and restrictions. Base mutant spawn registers squad membership, creates physics and runs control updates. Lua `alife():create` uses the CSE creation path. ALife registration also updates the graph, schedule, story and group registries. Going offline leaves that CSE in the world. [Stalker spawn](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/ai/stalker/ai_stalker.cpp#L673-L735) · [Stalker schedule](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/ai/stalker/ai_stalker.cpp#L1111-L1207) · [Mutant spawn](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/ai/monsters/basemonster/base_monster_startup.cpp#L335-L360) · [Lua creation binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_script.cpp#L695-L723) · [ALife registration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/alife_simulator_base2.cpp#L23-L56). |
| Equipment | The spawn path uses `GE_OWNERSHIP_TAKE` for a parented entity. The actor handler takes the child into inventory. `CWeapon::net_Import` updates condition, ammo, add-on visibility and zoom on a real item. For a visual proxy, the reusable data is the world visual, the visible equipment parts and the computed placement. `CWeapon::UpdateXForm` computes placement from native hand bones and treats reload, one-handed and dead states differently. [Actor ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Actor_Events.cpp#L30-L88) · [Weapon update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Weapon.cpp#L1225-L1270) · [Weapon placement](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Weapon.cpp#L184-L253). |

Demo playback is an example of packet delivery and locality handling,
but its phantom spectator is a dedicated spectator class and still goes
through `g_sv_Spawn`. Its flag does not turn a stalker, actor or mutant
into a render proxy. [Demo spectator](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/Level_network_Demo.cpp#L240-L265).

## Ranked implementation

1. **Add a render-only attachment and a batched evaluated-pose interface.**
   Keep ZoneM's IDs, interest management and attachment owner lifecycle.
   On the worker, read the actual third-person skeleton and the active
   gear's visual state from their existing native instances. Copy the
   evaluated model-space bone transforms, visibility, and the actor
   transform as one value snapshot. For gear, capture its actual world visual
   and transform relative to the same actor root after the world placement
   has been updated. Use the local player's own third-person visual as the
   source for peer poses. The worker's NPC samples currently carry the
   visual name, health, root pose, held item section and event serials.
   [Worker sample](../dedicated/zonem_host.script#L321)
   · [World transform binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_game_object.cpp#L77-L98).

   Capture only opted-in actors on a frame boundary synchronized with the
   engine's bone and game tasks. A hidden worker can skip scene rendering,
   and the background bone job is view- and distance-filtered. Sampling
   after a render callback alone would miss that worker. For the first
   fixture, measure whether explicit `CalculateBones(TRUE)` at a safe
   boundary is needed for fresh results. Compute source bones before copying
   as the player-legs path does. [Bone task](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/EngineThreading.cpp#L74-L144)
   · [Frame task synchronization](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrEngine/device.cpp#L529-L620)
   · [ZoneM worker mode](worker-mode.md).

   On the viewer, load a verified stock visual into an independent model.
   Apply a bounded pose snapshot after local animation evaluation and
   before submission. Use the native bone-copy implementation as the
   reference for updating skinning transforms and bounds. `CopyBonesFrom`
   itself requires a live local `IKinematics*` source. It matches equal-size
   skeletons by index and copies the source's render matrix. For a wire
   snapshot, require a matching model and ordered rig fingerprint and
   compute skinning matrices from the receiving bone's inverse bind
   transform. Carry visibility explicitly. Reuse the receiver's local
   interpolation, and clear buffered poses on a map or model change.
   [Bone-copy details](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Layers/xrRender/SkeletonCustom.cpp#L572-L619).

   Add an opt-in attachment creation mode that skips collision shape and
   physics-shell construction and leaves render registration intact. The
   existing `level.add_attachment` calls `SetParentLevel`, which calls
   `CreatePhysicsShell` when the model has shapes. The current proxy freezes
   and disables collision after creation. Keep gear as a visual child with
   the supplied relative transform. Avoid native inventory and weapon
   state on the viewer. Keep the current stock-cycle renderer as fallback
   for missing or invalid pose data. [Attachment creation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/level_script.cpp#L2960-L2976)
   · [Physics creation](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_attachment_manager.cpp#L1003-L1071)
   · [Current proxy](../client/gamedata/scripts/zonem_render.script#L766).
2. **Use Lua bindings to prove the coordinate contract first.**
   The shipped `bone_id`, `bone_transform` and `xform(false)` can read a
   handful of world-space samples. Convert to model space against the
   exact source transform. An attachment's Lua `bone_callback` supports
   returning a replacement matrix with `overwrite=true`. Test a small
   matched rig and weapon, then move batching to C++ before measuring
   population scale. The source path reads current matrices and does not
   recalculate bones. Validate the model and bone IDs before any call.
   `GetCurrentMotion` only fills data for a HUD inventory item. The
   `model_instance` attachment references an already-live local model and
   changes its render marker. It cannot supply an independent remote pose.
   [Bone readback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_game_object.cpp#L587-L628)
   · [Lua callback binding](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_attachment_script.cpp#L90-L103)
   · [Callback application](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_attachment_manager.cpp#L2052-L2058)
   · [HUD-only motion](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_game_object3.cpp#L2624-L2645)
   · [Model instance ownership](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_attachment_manager.cpp#L1787-L1819).
3. **Consider a compact blend snapshot after measuring pose traffic.**
   `IKinematicsAnimated` can enumerate active blends and expose motion
   slots. `CBlend` provides phase, speed, weight and partition or channel.
   The HUD code already replays a cycle with source phase and speed on a
   compatible model. The name helper is debug-only. Use validated local
   motion names and slot tables, with no pointer, callback or raw blend
   structure on the wire. Blend state alone omits final IK, custom bone
   callbacks and physics-driven corpse positions. The public attachment
   `play_motion` applies one requested cycle across every partition and
   substitutes idle if lookup fails, so independent partitions and phase
   would require a native extension. [Blend interface](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Include/xrRender/KinematicsAnimated.h#L39-L98)
   · [Blend state](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/Include/xrRender/animation_blend.h#L20-L58)
   · [HUD phase copy](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/player_hud.cpp#L3137-L3178)
   · [Attachment playback](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f8/src/xrGame/script_attachment_manager.cpp#L1380-L1418).

## Verification

The current baseline passed all 42 tests in the following command. These
exercise mocked attachments and worker frames. They do not execute native
pose-copy or game code.

```powershell
node --test test/renderer.test.mjs test/replicas.test.mjs test/population.test.mjs
```

For the first native prototype, use two disposable clients, a disposable
worker, and a private server package. Run the existing [paired playtest](../harness/playtest.mjs)
from a scratch working directory so its report goes there. Set all paths
to absolute paths before changing directories.

```powershell
node E:\ZoneM\harness\playtest.mjs --alpha <client-a> --bravo <client-b> --server <package> --worker <cordon-worker> --native --held --reload --reactions
```

Extend its existing `replicas.txt` readback for the prototype to log the
pose sequence, rig fingerprint and computed attachment matrices for a
sampled player, an armed stalker and a dog. The baseline harness already
checks visible shared NPCs and zero client stalkers and mutants in the
local ALife census. Add these prototype checks before broadening coverage.

- Hold one captured frame, compare source and both client model-space
  transforms for root, head when present and at least two non-root bones,
  and compare gear relative to the actor. Use `1e-4` positional and angular
  error for an unquantized fixture. Measure interpolation separately.
- Exercise walk, aim, weapon change or reload, a mutant attack, death and
  removal. Repeat with the worker's steady-state render disabled. Require
  advancing pose samples for a moving NPC away from the worker camera.
- Replay an old sequence and send a mismatched rig or malformed pose.
  Require rejection without changing the last applied pose. Clear the
  record on rejoin or map unload and verify the attachment count returns
  to baseline.
- Check that no proxy enters the native object list, scheduler, ALife
  registry, script binders, or physics shell list. Confirm ray queries and
  client saves behave as before, and the worker remains the command target
  for NPC combat and corpse loot. Sample transfer bytes and frame time on
  the same baseline scene before increasing the actor budget.

This audit changed no engine or runtime code. Native pose fidelity,
equipment coverage, off-camera refresh and scalability remain to be
measured on a built prototype.
