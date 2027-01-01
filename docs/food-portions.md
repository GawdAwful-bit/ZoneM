# Stock MRE portions pilot

The pinned Anomaly 1.5.3 `mre` is an `II_FOOD` with three native uses, removal at zero, and satiety, sleepiness and thirst influences. It specifies no required tool, timed booster or replacement item. Mint has a timed radiation boost and alcohol influence. The seven- and six-portion rations use the same item binder and remain outside this pilot. Run the [stock audit](../harness/food-portions-stock.mjs) against the private extraction to check the config, binder and existing reviewed item-use callbacks.

The MRE inherits `bind_item.menu_separate` and `bind_item.func_separate` from `booster_multi`. The binder can spawn a second object with one portion and decrement the original, or combine two same-section objects in the actor's inventory. The pilot checks exactly one owned MRE and binds its native ID and name within the live actor process. A split, unexpected owner, replacement object or mismatched portion count blocks new approval. The disposable proof runs with the native controls idle. Unrestricted production ownership would also need to account for those ordinary stock actions.

## Hidden native proof

Run from the checkout on Windows with Node 24+, the private pinned stock extraction, and a clean, stopped disposable Anomaly Game with the matching DX11 engine. The harness provisions separate private copies for the original and cold receiving games. The background option uses `WorkerWindow.exe` from an existing disposable dedicated package to hide each receiving game.

~~~powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
node harness/food-portions-live.mjs --live --source 'E:\Test\DisposableGame' --root 'E:\ZoneM\.local\mre-portions-live-01' --background 'E:\ZoneM\.local\DisposableServerPackage'
~~~

Use a new output directory outside the base Game. The harness starts a private loopback TLS playtest server and uses the ordinary authenticated bridge command dispatcher. A trusted test fixture issues one MRE in the private world database. The sidecar projects it only into an empty receiver inventory and verifies the uses applied by stock `alife_create_item(...,{uses=...})`. The probe calls the native `CInventory__eat` predicate, waits for the durable approved debit, then invokes the original `actor:eat` on that exact object. It requires one native use callback and reads back the same object after a partial use. After the last portion it requires the object to disappear from the actor, online lookup and ALife. The probe waits for the stock food animation interval between uses.

The expected sequence is `3 → 2` in the first game, a fresh native game observing exactly two portions for the same authenticated character, then `2 → 1 → 0`. The original approval is retried before native use to verify one debit. The run writes `food-portions-report.json` and a private SQLite database under the output directory. A debit committed before a process loss remains spent. A cold game receives the approved count without replaying the previous native effect.

## Core API and production wiring

- Open `openFoodPortions(db)` on the persistent world database. A trusted server caller uses `grant(characterId, lotId, {section:'mre',count:1,uses})` with the original grant ID and the host's exact 1–3 remaining uses. The pilot has one managed ration per character. The host currently extracts explicit uses for medical kits. A production MRE claim must add the analogous stable native before-release observation and reject a changed item or count.
- Bind `session(characterId, nativeRun)` using authenticated server state and the server-selected game generation. The test registry resolves the character from the server login event and supplies the run from its controller. Production should obtain both from the authenticated scene and its existing actor and down-state checks.
- `state()` returns `{id,section,uses,bound}` or `null`. On a fresh native process, project one MRE with the approved count, then call `bind(sample)` after verifying the exact actor-owned native object. Fence the retired process when the new native run binds. Keep managed MREs in the portions path for grant, projection, observation and approval. The generic inventory path measures non-ammo objects and would treat a ration's portions as a single item.
- `offer(sample,active)` requires the bound object and exact approved portion count. `approve(token,sample,active)` saves the one-unit debit and immutable receipt together. Retries return the scoped receipt without another debit. `confirm(token,evidence)` checks one exact native callback and the `n → n−1` transition, including removal at zero. Keep new offers blocked until that confirmation. Native observations supply evidence and cannot grant or refund portions.
- Production client wiring needs the native-use gate, exact ownership and portion samples, and a callback acknowledgment on that existing control path. Integrating the free-play run also requires authority over split, merge, drop, trade or transfer of a managed ration. Package the new `src/food-portions.mjs` alongside the existing server food module once the production path imports it. The live harness, module adapter and Lua sidecar run from the checkout. This pilot changes no shared entrypoint.

## References and tests

- CoP PvP's `CInventory::Eat` checks inventory and parent, then calls `CEatableItem::UseBy`. The stock implementation decrements portions and the inventory removes the object when it is empty. The match path supplies the distinction between using a portion and removing an item. [CoP ownership and removal](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Inventory.cpp#L1036-L1070) · [CoP portion decrement](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/eatable_item.cpp#L79-L114)
- xrRazom publishes `INV_F_REMAINING_USES` separately from consumed-item removal, persists the peer field and restores it with the inventory snapshot. The ZoneM pilot keeps the durable balance on the server and uses client evidence to confirm the authorized transition for one scoped object. [xrRazom use mutation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_item_intent_send.cpp#L673-L695) · [xrRazom restoration](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_pending_restore.cpp#L94-L103)
- Pinned Monolith loads `max_uses` and `remove_after_use`, keeps the remaining count separately from item condition and decrements it in the stock use routine before the actor callback. The harness compares that count and leaves food effects to the engine. [Monolith native count and save](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/eatable_item.cpp#L45-L72) · [Monolith use and decrement](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/eatable_item.cpp#L123-L170)

~~~powershell
node harness/food-portions-stock.mjs
node --test test/food-portions.test.mjs test/food-sections.test.mjs test/native-use.test.mjs
~~~

All 13 focused tests passed. The new coverage uses the real dispatcher and SQLite with offline authenticated-scope fixtures, and the native sidecar with Lua engine mocks. The Windows game proof is pending.
