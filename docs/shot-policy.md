# Ordinary PM shot policy

`createShotPolicy()` is a server-side adapter for the native `wpn_pm` only. It confirms a shot intent when the same authenticated scene session provides a compatible decrease in the observed magazine with unchanged FMJ reserve. One observed round can confirm one intent. A fresh action sequence with the same callback count does not allow another shot from that count in the same magazine.

## Scene integration

Create one policy per authenticated session and discard it on disconnect. Call `update` once per valid scene sample, including samples with no shot intents. Pass the server-owned pose, the native inventory and mailbox sequence already carried by the scene frame, and the ordinary PM actions that survived the existing action acknowledgement and standing checks. Pass `false` as the fourth argument when the server disallows shots. This discards pending evidence while advancing the replay watermarks for that sample.

```js
const policy = createShotPolicy(); // Store on the active scene session.

// After validating inventory and processing the scene's ordered actions:
const approved = policy.update(pose, {
  seq: message.seq,
  inventory: message.inventory,
  actions: eligiblePmActions,
}, now, !player.down);

for (const { pose: firingPose, action } of approved) {
  player.shots++;
  simulation?.shoot(firingPose, action, now, geometry);
}
```

Replace the immediate `wpn_pm` path when wiring this in. Keep advancing the existing mailbox acknowledgement for processed action intents so an intent queued here is not retransmitted indefinitely. Leave other weapon paths to their existing policy. Use `policy.reset()` on a discontinuity such as a server-controlled inventory restore. This clears pending state and keeps the current session's replay watermarks. A different authenticated connection starts with a new policy and an uncredited baseline. The adapter also resets on an observed weapon or level change.

`update` returns zero or more approved `{ action, pose, receivedAt }` records. The policy stores a copy of the server pose and native aim ray at intent receipt. Dispatch uses the current server time and the existing simulation ray, geometry, and target checks. The retained shooter pose supports delayed ammo confirmation. NPC positions still come from the current host snapshot, with no rewind. This adapter has no effect until it is called from scene code.

## Evidence and bounds

- The stock Anomaly 1.5.3 `w_pm.ltx` sets `ammo_mag_size` to eight for ordinary `wpn_pm`. The policy uses that capacity to bound per-session evidence and queued intents. It accepts the six-action scene batch limit and keeps each intent and each observed round for up to 1,200 ms by default. `createShotPolicy({ windowMs })` accepts 1–5,000 ms. This window governs transport and observation delay.
- A magazine step from 8 to 7 can confirm a native callback count of either 8 before the shot or 7 after it. When a sample captures several decrements, the adapter creates one candidate per round. An eligible intent may arrive before or after its matching inventory change. Repeated frame sequences, repeated action sequences and backward server times cannot supply new evidence.
- A magazine increase establishes a new epoch only when the reported FMJ reserve falls by the same amount. An exact reserve decrease on a later sample can confirm the increase within the evidence window. The policy quarantines unbacked increases, and a return through those unconfirmed rounds creates no evidence. A magazine decrease alongside a reserve change is ambiguous, including a native unload back into reserve. The final round can confirm a shot if reserve stays unchanged. Reserve-only changes create no shot evidence.
- First samples, reconnects and weapon swaps establish a baseline without credit. An observation gap discards unmatched evidence and cannot confirm shots taken during the gap. An unseen shot hidden by an intervening reload cannot be recovered from the current fields. The native packet reports plain `ammo_9x18_fmj` reserve. Reloads from another compatible ammunition section or changes combined with separate pickups, transfers or drops can therefore be refused until the policy sees a verifiable baseline. The adapter creates no weapon stats, rounds, loot or starting stock.

## Trust boundaries

The current Lua `actor_on_weapon_fired` callback captures a weapon section, a magazine count and a camera ray. The inventory sample independently reads the active magazine and carried FMJ boxes from that same client. The authenticated server can correlate those observations, reject repeats, and cap how much ammunition evidence can be spent. A modified client can still fabricate a coherent sequence of magazine, reserve and aim values. The host supplies the NPC observations and hit checks. It has no independent view of this player's native gun or magazine. Server-owned inventory and a trusted firing event would be needed for authoritative ammo validation. The adapter cannot distinguish a real shot from every possible native inventory mutation with the same observable count pattern.

```sh
node --test test/shot-policy.test.mjs test/scene.test.mjs test/simulation.test.mjs
```
