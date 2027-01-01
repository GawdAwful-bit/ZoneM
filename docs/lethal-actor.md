# Disposable native actor knockout probe

The paired playtest normally implements `downplayer` by calling the stock before-death binder directly. This overlay replaces that one command in a fresh private copy with one Monolith `actor:hit` submission. Only the actor running the copied client is the target. It uses the same wound type, zero impulse, self source and torso bone as the existing replica hit path. The probe sends no damage through the server and does not change the engine's damage rules. [Existing replica hit and knockout handlers](../client/gamedata/scripts/zonem.script).

## Integration

Use `node harness/playtest.mjs --native --background --lethal-actor --alpha ALPHA --bravo BRAVO --server SERVER` with two disposable installations. The runner uses the following staging contract. The source must be a stopped disposable launcher with no ZoneM mailbox. `report` must already exist outside the source. The stager creates `lethal-actor-client` under it and installs identical overlaid scripts in the copied payload and `Game`. It does not copy profiles, invites or appdata. Leave the other player's launcher on its ordinary path.

```js
import { stageLethalActor } from './lethal-actor.mjs';

// Before resolving the copied player's controller and mailbox.
const lethalActor = stageLethalActor({ disposable: true, source: bravo.path, report });
bravo.path = lethalActor.out;

// After Bravo has joined and the existing test marker is present.
const shot = lethalActor.arm();
try {
  await issue(bravo, 'downplayer');
  await check('native lethal hit triggered Bravo’s knockout', () => {
    result.lethalActor = shot.read();
    return result.lethalActor?.verified === true && result.lethalActor.command === bravo.actor.command;
  });
  // Continue the existing server-down, peer-replica and first-aid checks.
} finally {
  shot.close();
}
```

`arm()` requires a complete current `scene.txt`, the live replica marker, an online bridge and the ordinary `test.flag`. It writes a single-use marker tied to both the stage nonce and bridge generation. `shot.read()` returns the latest complete receipt or `undefined` while a write is incomplete. It throws for a complete receipt with invalid ordering or scope. `shot.close()` removes the owned marker and leaves the receipt for the private report. The probe never retries a hit automatically. If the runner needs another shot, start a new disposable trial.

## What counts as evidence

1. The armed copy queues one 10-power wound on `bip01_spine1` while the actor is live, healthy enough for a hit and in the current replica scene. The receipt records the game command ID and pre-hit HP. The probe checks any exposed no-harm or admin protection and the stock spawn-immunity timer before submission.
2. The exact local actor, source, weapon ID, wound type, bone, impulse and direction must match the engine's before-hit callback. The subsequent native hit callback must identify the same source and bone, with positive power after the actor's hit handling. A successful script submission alone proves only that the event was queued.
3. The before-death callback must identify the same actor as the hit source, occur in the same engine tick as the matching hit, and read native HP at or below zero before ZoneM's handler runs. ZoneM's normal handler must then return the actor alive at its existing knockout HP and queue a new `down` action. The overlay observes both sides of that handler and leaves its flags and health writes to production.

`verified: true` proves the local callback path and queued down action. The existing paired checks still need to show that the server accepted the down, the other client rendered the wounded teammate and stock first aid restored the actor. The observation window is 1,500 ms. A deferred callback beyond the matching engine tick, an immune actor, an absent bone, or a nonlethal hit cannot pass. The receipt retains the last observed step. Native god mode can stop a hit before the Lua callback, and stock wearables, immunity and engine last-chance settings can change the outcome. The probe leaves those settings alone.

## Reference decisions and verification

- CoP PvP resolves the source and destination in `GAME_EVENT_ON_HIT`, then runs and broadcasts the match event. The actor damage and death paths remain separate engine events. The probe uses Monolith's native hit / before-death path on the disposable single-player actor instead of importing the PvP match lifecycle. [CoP match event](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_base.cpp#L757), [CoP actor damage](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor.cpp#L457).
- xrRazom receives a proxy hit, resolves the native attacker or falls back to the local actor, and calls the local actor's native `Hit`. Irrecoverable avatar death is a separate reliable event. This harness reuses the local native damage path and leaves ZoneM's existing before-death interception responsible for the recoverable knockout. [xrRazom peer hit](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_npc_hit.cpp#L330), [xrRazom avatar death](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L1102).
- Pinned Monolith's `CScriptGameObject::Hit` creates `GE_HIT` from the Lua hit object. `CActor::Hit` can zero damage in god mode and otherwise exposes the stock before-hit and hit callbacks. If the resulting health is lethal, `CEntity::Hit` calls `KillEntity`, which invokes the single-player actor before-death callback. The stock Anomaly binder forwards these callbacks. Its spawn immunity is checked in `_g.script`, and the stock Cordon starting actor configuration gives `bip01_spine1` a 1.0 hit scale with zero last-chance health and invulnerability time. [Script hit](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_game_object2.cpp#L206), [actor hit and god mode](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor.cpp#L670), [lethal condition handling](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/EntityCondition.cpp#L314), [before-death call](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Entity.cpp#L265).

```powershell
node --test --test-concurrency=1 test/lethal-actor.test.mjs
```

The focused tests compile the generated client, check disposable staging and simulate native callback delivery into the overlay and the existing Lua knockout handler. They verify rejection of blocked, nonlethal, mismatched and directly invoked before-death paths. The January 1 Windows paired trial passed all 68 checks. At 36,796 ms the test requested a stock wound on Bravo at full health. At 36,812 ms the native before-hit and before-death callbacks reported power 10 and zero HP. The normal handler kept the actor alive at 0.05 and queued the first down action. Alpha saw Bravo at zero, got missing-medkit feedback, then saw "Give first aid to bravo (F)" with a kit. Looking away hid the prompt. The stock treatment spent one of two uses and restored Bravo’s native health. Both games shut down cleanly.

The force was a self-sourced hit in a disposable client. The trial did not verify a remote attack or authorize player damage on the server.
