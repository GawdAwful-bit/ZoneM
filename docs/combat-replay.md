# Combat mailbox replay

Run with Node.js 24 from the repository root.

```powershell
node harness/combat-replay.mjs
node harness/combat-replay.mjs --scenario receipt-recovery
node --test test/combat-replay.test.mjs
```

The replay creates disposable Cordon and Garbage mailboxes and a temporary SQLite world. It drives the production simulation connector, scene, shot policy, zone manager, story ownership registry, and loot persistence. A controlled monotonic clock advances the connector's actual polling callback in 50 ms steps. The replay writes synthetic worker frames and replies through the real mailbox files. It launches no game and opens no multiplayer listener.

| Scenario | Checks |
| --- | --- |
| `lethal-and-loot` | Two near-simultaneous ammo-backed shots at one stalker, a delayed death frame, and a control where the earlier death frame suppresses the second command. Two players contest one loot token. The original claimant gets one durable receipt even after traveling before the reply. |
| `routing-and-travel` | Separate native strike sources, power values, and recipient acknowledgments. Transfer fences pending origin commands and old target handles. The destination uses its own sequence even when the NPC ID exists in both workers. |
| `story-fence` | An ownership lease fences a queued shot and an old population row. A fresh action can reach the destination owner after commit. |
| `shot-lag` | Dispatch accepts the original victim on-ray within budget, drops shots older than 1.5 seconds, and rejects a victim that moves off-ray while queued. |
| `strike-lag` | Drops a strike withheld for 2.4 seconds even while its recipient remains active. A younger strike retains only the remaining portion of its worker-origin lifetime. |
| `receipt-recovery` | A corrected reply settles after an incomplete matching line. A real SQLite writer lock tests recovery, stable receipt IDs, and the retry limit. |

The CLI prints JSON and exits nonzero on a regression.

## Connector and worker behavior

1. A confirmed claim settles its native token once and keeps the validated payload, original callback, and receipt ID in memory until persistence succeeds or retries are exhausted. SQLite busy and locked writes get up to six attempts with retry delays of 100, 200, 400, 800, and 1,000 ms. The connector can keep dispatching combat while a receipt waits between attempts. Exhausted writes log failure and report the claim as unsuccessful to its viewer. No second native claim is sent.
2. Reply parsing validates the whole line against the active command's verb and sequence. An incomplete or malformed matching line leaves the mailbox slot active for a corrected result until the five-second deadline. An explicit worker `error` is terminal.
3. Shot dispatch retraces the accepted shooter pose and ray against the latest worker population and geometry. The originally selected victim must still be the first eligible target. Story owner and revision fencing also applies.
4. The server advertises `strike-origin 1` before `END` in `targets.txt`. A compatible worker appends the revision active for the struck proxy at hit capture as the ninth attack field. The server checks the revision and original recipient membership and uses its own publication time as a conservative upper bound on the strike's age. No worker timestamp is compared with the server clock. Compatibility mode retains receipt-time aging for an older worker. An updated worker emits the original eight fields for an older connector. A connector that sees revision-bearing rows stays in timed mode for that worker. Client hit messages keep their existing layout.

The replay models one lethal engine application and a second command declined by the synthetic worker. The native worker's `hit` reply confirms that it queued a hit. Live DX11 testing still needs to observe two outstanding engine hits, final health and death attribution, and the resulting corpse inventory.

The write backlog is in memory. If the connector or process closes, or all attempts fail, a native item can have been removed without a persisted receipt. Crash recovery needs a durable outbox or recoverable worker receipt protocol. A retry after a transient lock uses the same receipt ID to preserve storage deduplication.
