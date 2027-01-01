# Whole-world squad checkpoint adoption

`openSquadAuthority` has an opt-in batch adapter for a quiescent native checkpoint containing at least two tracked squads. It replaces the owner of the complete cohort in one SQLite transaction. Each revision advances once, and the original registration roster and all recorded deaths stay intact. The adapter is for a trusted controller with exclusive worker directories. The production server and the existing native `--owner-checkpoint` trial still use their existing paths.

## Controller integration

1. Provision a fresh private game directory. Before copying a save or starting a process there, call `authority.reserveCheckpointDestination({ source: { worker, generation }, level, root })`. The generation is `{ stem, native, marshal }`, with both complete SHA-256 values. The destination must be on a different worker level, have the standard provision marker, and have no appdata, worker lock, generated `zonem-fs.ltx` or existing authority identity. The reservation persists across reopen. Its worker may cold-load privately for proof collection. SQLite refuses enrollment and incoming leases to that identity while it is reserved.
2. Stage a whole-world descendant of that exact source generation, following the existing [native checkpoint route](squad-common-root.md#atomic-owner-replacement-on-an-isolated-checkpoint). Use the staged generation's own manifest, retain the original generation as the destination's `origin`, and observe the complete roster and each squad's native outcome twice in one cold receiver epoch. Collect native deaths, surviving IDs, parent links, and the inventory fields the adapter can verify. Include tracked squads with no survivors. An empty active population frame supplies no proof of a fully retired roster.
3. Stop the exact owner and cold receiver processes and retain their worker-level and boot-epoch files. Through the trusted controller, acquire each existing worker lock exclusively using `wx` after its process has exited. Write `squadCheckpointSeal(proof)` as the contents of `.zonem-host.lock`. Use state `retired` for the source and `verified-cold` for the receiver. Hold both seals through the result. Leave the retired source fenced after a successful commit. Only the fresh destination's verified-cold seal is eligible for release when its controlled launch is authorized.
4. Await `authority.adoptWorldCheckpoint({ source, destination })`. It returns `true` only after ownership and its evidence commit. Unmatched proof returns `false`. I/O and SQLite failures can reject the operation, leaving no partial ownership update. Keep a failed receiver private. A failed attempt's reservation continues to fence that identity and can support a retry with verified evidence. The adapter never clears worker locks.

The trusted proofs use the following structure. Each frame's epoch and sequence come from the same cold receiver that wrote `worker-epoch.txt`. `evidence` is a SHA-256 digest of the adapter's canonical native observation for that squad. The source entry and both independent native observations must carry the same canonical evidence. The registered commander may be dead. The current native successor, when present, belongs in the observed digest.

```js
const source = {
  state: 'retired', worker: oldWorker, root: oldDirectory,
  epoch: oldBootEpoch, generation: ownerGeneration,
  squads: sourceObservations, // [{ squad, revision, dead, evidence }]
}
const destination = {
  state: 'verified-cold', worker: reservedWorker, root: freshDirectory,
  epoch: receiverBootEpoch, generation: stagedGeneration, origin: ownerGeneration,
  first: firstColdFrame, last: laterColdFrame, // { epoch, sequence, squads: [{ squad, dead, evidence }] }
}
const adopted = await authority.adoptWorldCheckpoint({ source, destination })
```

Treat the reservation, exclusive directory custody, and native observations as one controller responsibility. A name, matching roster, or manifest alone cannot certify ancestry. The authority binds both directory identities, checks their exact seal and boot markers, and streams both `.scop` and `.scoc` files from each generation to verify their fingerprints. It rechecks the manifest, file identities and seals under the SQLite writer lock. The controller is responsible for observing real native state from the sealed generation, ensuring a genuinely fresh provisioning and staging history, and keeping unrelated simulation out of the reserved directory. The proof is a server adapter contract, with no client endpoint or role for SQL supplied by a player.

The final transaction checks the current complete database owner set, revisions, immutable roster and death records, exclusive source ownership, and absence of an incoming or outgoing lease. The receiver cannot move independently evolved registered state into the batch. Any missing squad, additional squad, stale revision, unequal pair of observations, or conflicting native or Marshal file withholds publication. The transaction writes one `squad_world_checkpoint_moves` row and one `squad_world_checkpoint_squads` row per squad, with the final revision, roster, deaths, and evidence. A previous source can no longer enroll or receive tracked squads after a successful commit. Cached squad rows from that source become stale immediately. The receiver publishes only from its own fresh frames.

## Reference decisions and verification

- Original CoP loads the saved objects and invokes `PerformIDgen` for their original IDs in `xrGame/alife_storage_manager.cpp`, then loads the registry in that same world. `xrServer::PerformMigration` returns without moving those entities to a second match registry. The ID restoration supports exact existing roster identity within one generation. ZoneM adds a cohort-wide authority transaction for independent workers. [Pinned sources](references.md)
- xrRazom's `xrr_squad_rows.cpp` claims the host ID in `xrr_host_row_claim_id` before `xrr_peer_link_members`, and pins the resulting peer squad against saving. `xrr_on_alife_save` saves the peer database with the native save name, and `xrr_on_alife_ids_restored` rebinds after ALife reload. ZoneM similarly matches observed identity and validates companion save state before publication. The reserved destination is an isolated native descendant with no authority until the whole cohort commits. [Pinned sources](references.md)
- Monolith `CALifeStorageManager::save` serializes the object and ALife registries into one generation. Restoration registers the original IDs in the loaded registry. The adapter treats the native file and Marshal companion together and never asks the engine to transplant individual squads into an existing target. [Pinned sources](references.md)

Run the focused suite with one test file at a time using Node's concurrency limit.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node --test --test-concurrency=1 test/squad-world-checkpoint.test.mjs test/squad-reconcile.test.mjs test/squad-publication.test.mjs
```

The focused fixtures exercise actual SQLite connections and publication gates with small synthetic native and Marshal files. They cover intact, partially dead and entirely dead squads, incomplete sets and cold proofs, independently used targets, same-size file corruption, active leases, a competing death during hashing, stale publishers, concurrent receivers, reopen, and rollback after the second attempted ownership write fails. Existing single-squad adoption and publication tests remain in the run. Native multi-squad staging still needs controller integration and a disposable Windows trial. Managed backup policy for in-progress reservations and their worker seals remains a separate integration concern.
