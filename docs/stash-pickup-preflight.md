# Pickup preflight on a disposable checkpoint copy

The pilot starts from the successful stock placement recorded in `.local/place326`. It checks the report against a private copy of the standalone SQLite world. It requires the original one-unit backpack spend, empty revision-zero container, and matching placement and cold-reopen identities. It copies and verifies the worker's current native and Marshal files and the manifest's previous generation. The current worker generation can be newer than the recorded placement checkpoint.

## Run the hidden worker

Supply the same stopped Anomaly Game build used for placement from a separate directory under `.local`. The pilot compares the executable with the checkpoint worker's executable before provisioning. Use a new destination directory with an existing physical parent. A stopped worker from the original run supplies only the save files and evidence. The pilot opens no source SQLite connection and creates no files in the original run.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/stash-pickup-preflight.mjs --live .local/place326 .local/source/Game .local/pickup-preflight326
```

The copied worker must cold-load the verified Marshal-backed checkpoint. The ordinary stash inspection first reads the exact tagged ALife entity and verifies the UUID, native ID, transform and empty contents. If the copied worker's actor is farther than 3 m away, the private Lua pilot checks an adjacent stock floor and positions that actor once. It then waits for a later actor update and records the actual position. A worker already within 3 m stays in place. Stock ALife streaming brings the box online.

The pickup readback requires the same `inv_backpack` to exist online with the same native ID and remain empty in both engine inventories. A final read confirms that the actor is still nearby and the box is still online. Evidence records whether the box was already online when the actor check began. An ALife-only read does not count as a live result. There is no pickup, box movement, backpack grant or simulated Take. The copied worker stops through normal private shutdown and can save in its own directory.

`stash-pickup-preflight.json` records the source generation, copied ledger verification, actor positions and the two native observations. The runner checks the original report, ledger, save manifest and save fingerprints again after cleanup. If the box fails to stream online, the report retains the ALife and actor evidence gathered before the bounded timeout. This pilot verifies the worker-side proof only. A validated final Take, durable retirement and one-time backpack return remain separate. [Worker readback](stash-pickup-worker.md) · [Pickup eligibility](stash-pickup.md)

## References and evidence

- **CoP PvP `39c7348`.** `alife_storage_manager.cpp` saves the object registry and restores original IDs with `PerformIDgen`. `InventoryBox.cpp::OnEvent` maintains the online inventory as ownership events arrive. The pilot checks both loaded identity and online contents in the independent worker. [Pinned references](references.md)
- **xrRazom `8fe4b7a`.** The peer's `actor_on_stash_remove` hook cancels local removal and requests `xrr:stash_pickup`. The host's `host_stash_pickup` refuses a non-player-created box, an offline box, and a box with any online contents. The pilot verifies those native preconditions on the trusted copied worker. [Pinned references](references.md)
- **Monolith `5bfd2f8`.** `CALifeStorageManager` restores saved object IDs, `CALifeSwitchManager::try_switch_online` delegates streaming to the engine, and `CScriptGameObject::IsInvBoxEmpty` reads the stock online box. The pilot uses the existing native actor-position API on the copy and observes the normal online switch. It never toggles the box's streaming rules. [Pinned references](references.md)

```powershell
node --test --test-timeout=12000 --test-concurrency=1 test/stash-pickup-preflight.test.mjs test/stash-pickup-worker.test.mjs test/stash-pickup.test.mjs test/stash-world.test.mjs
```

The successful placement report, private SQLite copy and both copied save generations passed read-only verification without launching a game. The focused tests cover fresh-folder policy, bad placement identity, same-size save corruption, ALife rejection before actor movement, the actual positioning Lua with engine fixtures and the existing readback transport. The native Cordon preflight passed after loading a disposable copy. The original tagged ALife identity, the online stock box and both empty inventories agreed with the one-unit spend. This read-only trial did not retire the box or return a backpack. Keep private checkpoints and evidence outside Git, and recheck the references before follow-up. [Development workflow](../AGENTS.md)
