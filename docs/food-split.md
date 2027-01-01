# Native MRE split, combine and cold restore

The earlier single-item pilot verified native consumption and restored two portions by projecting the approved count into a fresh game. This fixture follows one three-use MRE across stock split and combine, with a cold load of the engine save after each transformation. It has its own SQLite world and leaves the single-item pilot and production code unchanged. [Single-item pilot](food-portions.md)

## Run the hidden proof

Use Node 24 on Windows with the existing `dedicated/WorkerWindow.exe`, the pinned private stock extraction and a clean, stopped disposable Anomaly Game. Set `--source` to that Game and choose a new output directory on the workspace drive.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/food-split-live.mjs --live --source 'E:\Test\DisposableGame' --root 'E:\ZoneM\.local\mre-split-01'
```

The runner provisions one private Cordon worker and starts three consecutive hidden native processes on that copy. It uses the existing worker shutdown and save validation path. Each restart requires the exact newly committed save stem and a verified Marshal companion. The cold phases read objects from the save. The only initial item creation is the explicit three-use fixture, after a stable empty MRE inventory check. The runner holds no network listener and requires no foreground input.

## Passing observations

1. The fresh native actor has no MRE. The seeded original has three uses, the actor as its online parent, and the same ALife parent and native ID.
2. `bind_item.menu_separate` allows separation. `bind_item.func_separate` leaves two uses on the original and creates a distinct one-use MRE under the same actor. Both objects have matching native IDs and parents in the inventory and ALife registries.
3. The first cold boot retains the actor ID, both MRE IDs and names, and the exact `2 + 1` counts. The runner reopens SQLite and checks the same character and lot before accepting this evidence.
4. `actor_menu_inventory.CUIActorMenu_OnItemDropped` receives the one-use object, the two-use original, and `iActorBag` for both list types. The stock `ActorMenu_on_item_drag_drop` binder releases the dragged donor and sets three uses on the original. The receipt requires the original ID and name, and the donor ID absent from both `level.object_by_id` and ALife.
5. The second cold boot retains the combined original and confirms the donor remains absent. The actor inventory and ALife child list agree. Each observation settles for 1.5 real seconds before the harness records it.

The fixture scopes each command to one native boot and a fresh verified observation. SQLite stores exactly one owner lot and advances its roster and receipt in one transaction. Exact receipt replay leaves the roster unchanged. A second private character is denied at every action. The trial binds both fixture characters locally through the existing `characters` table. Network authentication, concurrent player actions, transfer and production reconciliation remain outside this fixture. The headless combine test calls the engine's stock Lua dispatch entry with real objects. Mouse hit testing is outside its scope.

Read `food-split-report.json` for the boot epochs, saved checkpoint names, before and after IDs, owners and uses, secondary-character refusals, and shutdown evidence. `food-split.sqlite` holds the private ledger. A native mismatch leaves the last verified SQL stage and records the failure. Start a new output directory for a retry.

## Reference comparison and test evidence

- **CoP PvP.** `xrServer::Process_event_ownership` checks sender and current parent, updates `ID_Parent` and the owner's children, then broadcasts `GE_OWNERSHIP_TAKE`. `CActor::OnEvent` applies the take and reject. `CInventory::Eat` checks inventory and parent and invokes `CEatableItem::UseBy`. The inspected paths establish item and owner identity and empty-item cleanup. They provide no bag split and merge transaction. [Server ownership](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer_process_event_ownership.cpp#L14-L89) · [Client take and reject](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor_Events.cpp#L34-L104) · [Inventory consumption](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Inventory.cpp#L1036-L1070)
- **xrRazom.** Host and peer paths in `xrr_on_remaining_uses_changed` send `INV_F_REMAINING_USES` for owned objects. `bundle_snapshot` retains the per-item count on restore. Host `xrr_gather_party_section` and `xrr_consume_party_section` transfer or consume whole instances, including for multiuse items. The ZoneM fixture reads the native before and after roster under one owner and verifies conservation across the stock callbacks. [Host and peer mutation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_item_intent_send.cpp#L673-L695) · [Restore snapshot](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_pending_restore.cpp#L94-L103) · [Whole-instance handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_possession.cpp#L1549-L1605)
- **Pinned Monolith and stock Anomaly.** `CUIActorMenu::OnItemDrop` resolves the dragged and target objects and calls the stock Lua dispatch. `bind_item.script` checks two actor-bag positions, same multiuse section and the three-use cap. Monolith's `CEatableItem::save/load` saves the remaining count. The stock Lua binder also persists its per-ID uses table via Marshal. The stock audit checks the MRE config, split binder and drag dispatch scripts against the private extraction. [Native UI dispatch](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/ui/UIActorMenu_action.cpp#L77-L127) · [Native count serialization](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/eatable_item.cpp#L63-L75) · [ALife child enumeration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_simulator_script.cpp#L677-L681)

```powershell
node --test test/food-split.test.mjs test/food-portions.test.mjs test/food-sections.test.mjs test/native-use.test.mjs
```

All 18 focused tests passed offline. The new Lua test runs the pinned, locally extracted stock split and drag implementations with mocked engine objects. It checks that an extra ALife child blocks admission and a donor present only in the online registry blocks the combine receipt. SQLite coverage checks owner scope, reopen, ordered receipt replay and rollback. The three-boot native trial is pending. Recheck the pinned references before follow-up and keep private stock files, saves and databases out of Git. [Workflow](../AGENTS.md) · [Reference guide](references.md)
