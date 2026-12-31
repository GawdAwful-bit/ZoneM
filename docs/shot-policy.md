# Magazine checks for native fire

The server creates a separate shot policy for the currently observed weapon on each connection. It processes the native magazine, the total compatible reserve and the sequence of shot callbacks. The bridge keeps 9×18 FMJ drop counts separate from the compatible reserve. Legacy PM frames can still use the FMJ count. Other guns without compatible ammunition observations cannot issue damage through this path.

The policy binds each accepted callback to the server pose and aim ray at the original intent. It dispatches against the latest host snapshot and static geometry. The shot does not rewind a moving victim. A downed player, level transfer, reconnect or change of equipped weapon clears unmatched evidence. A server acknowledgement only establishes that a request was processed.

The stock base capacities are eight rounds for the PM, 30 for the AK-74 and two for the BM-16. Other sections have a defensive maximum of 512 rounds until a complete host weapon catalogue is available. This is a bound on tracking and cannot establish the real capacity of a variant.

## Evidence and bounds

- The stock Anomaly 1.5.3 `w_pm.ltx` sets `ammo_mag_size` to eight for ordinary `wpn_pm`. The policy uses that capacity to bound per-session evidence and queued intents. It accepts the six-action scene batch limit and keeps each intent and each observed round for up to 1,200 ms by default. `createShotPolicy({ windowMs })` accepts 1–5,000 ms. This window governs transport and observation delay.
- A magazine step from 8 to 7 can confirm a native callback count of either 8 before the shot or 7 after it. When a sample captures several decrements, the adapter creates one candidate per round. An eligible intent may arrive before or after its matching inventory change. Repeated frame sequences, repeated action sequences and backward server times cannot supply new evidence.
- A magazine increase establishes a new epoch only when the reported compatible reserve falls by the same amount. An exact reserve decrease on a later sample can confirm the increase within the evidence window. The policy quarantines unbacked increases, and a return through those unconfirmed rounds creates no evidence. A magazine decrease alongside a reserve change is ambiguous, including a native unload back into reserve. The final round can confirm a shot if reserve stays unchanged. Reserve-only changes create no shot evidence.
- First samples, reconnects and weapon swaps establish a baseline without credit. An observation gap discards unmatched evidence and cannot confirm shots taken during the gap. An unseen shot hidden by an intervening reload cannot be recovered from the current fields. Changes combined with pickups or transfers can prevent a reload from being confirmed. The adapter creates no weapon stats, rounds, loot or starting stock.

## Trust boundaries

The current Lua `actor_on_weapon_fired` callback captures a weapon section, a magazine count and a camera ray. The inventory sample independently reads the active magazine and compatible reserve boxes from that same client. The authenticated server can correlate those observations, reject repeats, and cap how much ammunition evidence can be spent. A modified client can still fabricate a coherent sequence of magazine, reserve and aim values. The host supplies the NPC observations and hit checks. It has no independent view of this player's native gun or magazine. Server-owned inventory and a trusted firing event would be needed for authoritative ammo validation. The adapter cannot distinguish a real shot from every possible native inventory mutation with the same observable count pattern.

```sh
node --test test/shot-policy.test.mjs test/scene.test.mjs test/simulation.test.mjs
```
