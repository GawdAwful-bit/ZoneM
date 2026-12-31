# Native peer actors in a ZoneM worker

xrRazom's `CXrrPeerAvatar` is a real `CActorMP` subclass with an ordinary
single-player `CSE_ALifeCreatureActor` server entity. The factory and
avatar spawn method can create this class without an xrRazom connection.
The co-op host's full proxy lifecycle depends on a live xrRazom role.
The smallest next step is to test the actual class on its own branch
with two local scripted avatars, then bring the proven actor behavior
to a private Monolith worker build. Keep the current stalker targets as
the control until the new path passes combat and save tests.

## Pins and build boundaries

| Role | Source |
| --- | --- |
| Original PvP reference, local `master` | `39c7348e42ff94b45c0924d093100af588664268`. [OpenXRay CoP upload](https://github.com/OpenXRay/xray-16/tree/39c7348e42ff94b45c0924d093100af588664268) |
| Actual avatar spike, local `develop-mt` | `8fe4b7aacecf40817bf87e05c1e63d1f57285dcc`. [xrRazom engine](https://github.com/Riabkov/xray-monolith-xrRazom/tree/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc) |
| ZoneM worker baseline | `5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12`. [Monolith MT](https://github.com/themrdemonized/xray-monolith/tree/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12) |

The xrRazom pin builds the avatar into a static xrRazom library. The
class uses modified `CActor` virtual methods and protected
`CActorMP` snapshot helpers, plus xrRazom's mirror, voice, item and
physics code. Build the pinned engine and use its matching companion
runtime and gamedata in a disposable copy. A single copied C++ file
cannot supply those dependencies. For a private compile use
`build.ps1 -Compile -Config DX11 -NoDeploy` from a separate checkout
at the pin. The branch's build script requires x64 VS 2026/MSVC v145,
Windows SDK 10.0.26100 and the separately supplied Steamworks SDK.
It links GameNetworkingSockets and Steamworks even if the probe never
starts co-op. Keep the matching runtime files under the disposable
game's `bin/`. Use a full rebuild after changing class layout or
inline behavior. [Build script](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/build.ps1) · [Toolchain checks](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/lib/xrr-compile.ps1#L86-L120) · [Avatar project](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/xrRazom.vcxproj#L375-L385)

ZoneM's worker patch and build checks target the Monolith pin. Apply
candidate changes in a private checkout and re-audit startup,
simulation and rendering anchors before using worker mode on another
branch. Start the avatar smoke test with normal DX11 initialization in
a disposable game. The existing worker mode still needs DX11 at startup.
Keep upstream notices with test builds and check the source and binary
redistribution terms before integration. [ZoneM worker build](worker-mode.md) · [xrRazom notice](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/NOTICE.txt) · [License](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/License.txt)

## What to reuse

| Step | Original PvP | xrRazom and the ZoneM decision |
| --- | --- | --- |
| Factory and ownership | The actor factory selects the MP instance and `CSE_ActorMP` in a match. `game_sv_mp::SpawnPlayer` creates `mp_actor`, marks it `LOCAL` and `ASPLAYER`, and the server replaces the matching native client's owner entity. [Factory](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrServerEntities/object_factory_register.cpp#L219-L233) · [Spawn and owner assignment](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L550-L600) | xrRazom registers `XRRAVATR` as `CXrrPeerAvatar` plus plain `CSE_ALifeCreatureActor`; `[xrr_avatar]:actor` uses a no-op binder. The class clears `ASPLAYER` before base spawn, removes actor PDA spots and starts animation. Spawn with the flag already clear, so the server/ALife cannot interpret the entity as the main actor before client spawn. Keep `g_actor`, `db.actor`, current control/view and the ALife graph actor unchanged. Use a separate factory pair and allowlisted section in a Monolith port. [Registration](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrServerEntities/object_factory_register.cpp#L253-L261) · [Section](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/configs/mod_system_xrr_proxy.ltx#L1-L11) · [Spawn override](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L45-L81) |
| Pose and gear | Native match object updates address engine IDs and call `net_Import`. `CActorMP::net_Import` feeds movement and physics state, with the receiver arming correction prediction. [Receive](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L138-L189) · [Actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L11-L143) | xrRazom deliberately delegates native serialization back to `CActor` for its single-player server entity. Its separate `PLAYER_STATE` validates sender identity, resolves the avatar from the registry and rejects stale sequence values. It feeds `NET` and `NET_Last` with local timestamps and arms physics correction only with the physics slice. Position-only updates place the movement controller directly. Equipment and weapon transitions have separate reconciliation; defer them. [Overrides](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.h#L102-L132) · [RPC dispatch](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L156-L232) · [Pose and prediction](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L126-L318) |
| NPCs and hits | `CEnemyManager` gives actor-derived enemies actor-specific handling. The stalker path-blocking evaluator and ALife switching use the one main actor. Match `GE_HIT` is queued through game-state events. [Enemy scoring](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/enemy_manager.cpp#L88-L128) · [Path evaluator](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/stalker_property_evaluators.cpp#L385-L404) · [Hit dispatch](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event.cpp#L128-L144) | Actor RTTI helps generic NPCs see an avatar as a player, while Lua class tables can miss `XRRAVATR`. xrRazom adds scoped Lua classification and combat filters, host player enumeration and nearest-peer scheduling. The last two use the active host registry and peer-view cache. Its avatar `Hit` only relays to the owning peer. A ZoneM port needs its own hit capture keyed to the bridge handle and a separate decision about peer-centered ALife activation. Test the class with already-online enemies first. [Lua filters](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/xrRazom/gamedata/scripts/xrr_patch_common.script#L161-L197) · [Native player enumeration](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_player_targeting.cpp#L50-L77) · [Scheduling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp#L31-L72) · [Hit relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L460-L515) |
| Cleanup | Disconnect kills the player's match actor and queues corpse cleanup. `GE_DESTROY` checks the native client owner and processes owned children. That match policy would leave the wrong persistent state in an ALife worker. [Disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L632-L650) · [Destroy](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_destroy.cpp#L23-L90) | xrRazom creates and seeds a registered CSE, registers its peer association, switches it online, then clears its save flag and pins switching. Its actor CSE has a class-specific `can_save()` override. On release it sends native destruction for online entities, handles offline release separately, and drops registry/relations state. Preserve that ordering for ZoneM, fence reused IDs and wait for both entities and children to disappear before saving. [Spawn and release](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_proxy.cpp#L408-L568) · [Save override](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrServerEntities/xrServer_Objects_ALife_Monsters.cpp#L1445-L1450) · [Native release](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_entity_release.cpp#L330-L371) |

## Disconnected spike

1. **Prove the class with the actual xrRazom build.** Start a normal
   local Cordon ALife session with the matching `[xrr_avatar]` section
   and its binder. Keep xrRazom hosting and peering off. The generic
   `alife():create("xrr_avatar", pos, lvid, gvid)` route is available
   in this role and can register the CSE. Use a valid local graph node
   in the activation bubble and wait for its live object. Verify both
   engine IDs and their class, then exercise `set_actor_position` on
   one avatar at a time. The setter operates on its supplied actor;
   position is the scope of this Lua smoke test. The direction setter
   changes the actor's camera and is insufficient to prove body yaw
   or locomotion. Keep saves disabled during this generic-create smoke
   test because it does not run the host's save-flag step. Release using
   xrRazom's `xrr_release_direct(id)` and await live/server absence.
   `xrr_proxy_spawn` and `xrr_proxy_release` require `xrr_host()`;
   the checked Lua registrations expose generic creation and avatar
   queries but no standalone pose or proxy lifecycle API. [Generic create](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_simulator_script.cpp#L694-L722) · [Role check](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp#L120-L136) · [Lua transforms](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/script_game_object2.cpp#L469-L526)

2. **Drive two avatars through the existing worker mailbox.** Add a
   private native test adapter on the xrRazom pin with three operations:
   create from a checked position and graph anchor, apply a fresh
   position sample, and retire by worker-owned handle. Refactor only
   the native create/pin and destroy ingredients out of the co-op
   helpers. Use a level-local registry mapping each existing opaque
   ZoneM target handle to its engine entity and generation. Run on the
   game thread. Validate section, graph position, identity and
   snapshot freshness before calling native code. The existing
   `targets.txt` row has XYZ and no yaw or locomotion state. Begin with
   position-only movement and a known idle pose; exercise any native
   movement-state and yaw input with local fixtures before extending
   transport. For combat, capture native `SHit` on the avatar, preserve
   the handle and capture revision, and adapt it to the existing
   `attacks.txt` receipt. Keep character damage resolution in the
   connected client for this spike. Prevent the avatar death camera,
   stock use/loot and story side effects. Feed no simulated input to
   the main actor. [Worker snapshot and attacks](../dedicated/zonem_host.script#L53-L119) · [Bridge publication](../src/simulation.mjs#L164-L185)

3. **Port the proven subset to Monolith.** Monolith already compiles
   the `CActorMP` files and drives non-controlled actors through
   `CActor::shedule_Update` when its snapshot queue is fed. Use a
   distinct factory pair, the no-op binder and the local pose adapter.
   Audit base actor globals, physics/collision, AI and script
   classification, ownership, and non-saving CSE behavior before
   enabling the backend. `CSE_ALifeCreatureActor::can_save()` currently
   returns true in Monolith; port the explicit class-scoped save guard.
   Start with empty inventories and skip co-op-specific equipment,
   vehicles, death, story updates, and persistent character data.
   Pause creation and drain the avatar registry before both live and
   shutdown saves. Add peer-centered activation only after a test
   separates a missing target from an offline or unscheduled attacker.
   [Monolith factory](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/object_factory_register.cpp#L231-L243) · [Actor update](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor.cpp#L1779-L1926) · [CSE save behavior](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrServerEntities/xrServer_Objects_ALife_Monsters.h#L343-L353) · [ZoneM save gate](../dedicated/zonem_host.script#L925-L934)

## Acceptance checks

- In a disposable Cordon process with no xrRazom session, spawn two
  avatar objects at separate valid points, move each independently,
  check actual world coordinates and bone motion, and confirm the main
  actor and camera are unchanged. Keep the actors unarmed.
- Drive the same two handles through the ZoneM worker mailbox. Require
  distinct native IDs, a native stalker or mutant attack on each
  intended avatar, one matching client receipt per strike, and no
  cross-routing. Start with nearby online enemies. Repeat with separated
  encounters and report whether both attackers were online. Use the
  existing [combat and duel harnesses](targeting.md).
- Expire a handle, reconnect with a fresh handle, and repeat with a
  level handoff. Reject late samples and hits for the retired generation.
  Verify avatar objects, ALife entries and any children are absent after
  teardown. Run a live checkpoint and cold restart without any avatar
  restored. Check that the active process can reacquire both handles
  after the live checkpoint.

```powershell
node --test test/targets.test.mjs test/host-combat.test.mjs test/target-recovery.test.mjs test/worker-mode.test.mjs
```

All 25 existing tests passed. They cover the current bridge routing,
expiration, reused IDs, save gates and pinned worker patch. The
disconnected avatar path and Monolith adapter have source evidence
only. No native build or live game was run for this audit.
