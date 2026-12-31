# Server-owned PM loadout

`openLoadouts(db)` stores the approved stock `wpn_pm` magazine, compatible `ammo_9x18_fmj` reserve and weapon condition for each durable character. Open it on the world database after creating the `characters` table. The first approved state for a character is `{ loaded: 8, reserve: 32, condition: 1 }`. The reserve represents the two observed 16-round FMJ boxes in the starting loadout. The database retains spent rounds and wear across reconnects and restarts.

## Read and observe

- `get(characterId)` returns the approved `{ loaded, reserve, condition }`. It initializes the stock state on the first call for a checkpointed character.
- `observe(characterId, { loaded, reserve, condition })` accepts a native PM and compatible FMJ sample when the total rounds and PM condition did not increase. Loaded rounds must be an integer from 0 to 8. Reserve must be an integer from 0 to 100,000, matching the scene observation range. Condition must be finite and between 0 and 1.
- Both reload and unload can move rounds between the two counts. A sample can also show movement and consumption between frames. The result is the approved state. An invalid sample or an increase returns `false` and leaves the previous state in place.
- Pass the authenticated character ID and route only timely PM observations from the current actor. Use the compatible FMJ reserve rather than the reserve of a different weapon or ammunition type. Frame ordering, shot validation and native reconciliation stay with the caller.

## Credit confirmed rounds

- `take(characterId, requestId, count)` credits 1–16 rounds to reserve for an approved drop pickup. Use the durable drop's stable server ID as `requestId`, so competing requests for that drop share one credit key.
- `credit(characterId, receiptId, count)` credits total rounds from a trusted FMJ loot receipt. For a receipt with multiple ammo boxes, the count is the number of boxes times rounds per box. Keep the original receipt ID.
- Both return `{ loaded, reserve, condition, replayed }`. The first credit returns `replayed: false`. An identical retry returns the **current** approved state with `replayed: true` and applies no credit. A source/key already used for another character or another count raises `CREDIT_CONFLICT`. Drop and loot keys have separate namespaces. A credit that would exceed the reserve bound raises `RESERVE_LIMIT` and leaves the receipt unused.

Only trusted server code should invoke credits after it establishes the underlying transfer. The module commits the credit and its deduplication key together. Use the same SQLite transaction for an approval or delivery outbox stored in that database. The methods join an enclosing transaction using a savepoint. Retries can inspect the credit result without materializing the native rounds a second time.

Apply the persistent loadout to the native PM on connection before enabling PM observations. Coordinate a confirmed pickup or loot credit with its native delivery acknowledgement, so an observation taken before the credit arrived cannot consume the newly approved rounds. When using the loadout as the source for PM reserve restoration, account for any existing FMJ receipt or inventory projection through the same delivery path.

## Live integration

The packaged client negotiates PM tracking during login. A fresh game restores the approved gun wear, magazine and FMJ reserve before reporting gameplay. When the stock magazine and boxes already match the first issued loadout, the native gun keeps its generated wear. Subsequent observations cannot repair the gun. An inconsistent active magazine or an increase in total stock resets the shot evidence window. A depleted magazine alone cannot fund a dropped box. The live observation still depends on the client reporting what happened.

The server loads unclaimed boxes from SQLite. Disconnecting releases the owner's local reference, leaving the box available in the world. The first accepted pickup removes the box and credits the recipient's reserve in one transaction. Existing outstanding FMJ loot receipts are reconciled with the PM reserve on a fresh connection. Other tracked items follow normal inventory delivery. The current projection requires one owned stock PM and the standard FMJ layout. Alternate cartridges, replacement guns, repairs and general equipment ownership remain open.

The paired harness with `--native --worker <path> --held --firing --reload --rejoin --death` verified a new Anomaly process recovered the same measured magazine, lower FMJ reserve and weapon condition within 0.0001 while its peer stayed online. Use `--gear` in place of `--rejoin --death` to restart the server during a drop and check fresh games for both players.

Run `node --test test/loadout.test.mjs test/ground.test.mjs test/persistence.test.mjs test/shot-policy.test.mjs` for focused checks.
