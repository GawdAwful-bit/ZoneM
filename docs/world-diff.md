# Offline worker population comparison

Compare two existing `population-out.txt` files from distinct worker captures. Prefer saved copies or the final mailboxes from stopped disposable workers. The command reads both files and sends its JSON report to stdout.

```powershell
node harness/world-diff.mjs --left PATH_TO_FIRST_FRAME --right PATH_TO_SECOND_FRAME `
  --left-worker first-cordon --right-worker second-cordon `
  --left-level l01_escape --right-level l01_escape
```

Worker and level labels are optional on raw inputs. Supply levels to compare positions and yaw within the same map. Different known levels appear as a difference without comparing their local coordinates. Other compared fields are health, model and held weapon. Sequence headers are local to their captures. Targets and combat event counters are local observations and are excluded from the comparison.

## Identity and report fields

- `shared` contains one clean observation per side joined by a common explicit alias. `sharedAliases` lists only evidence present in both frames. Raw story tags are claims about an authored actor, and compatible claims in the audited stock catalogue show a `catalogue:` alias. Separate worlds can each carry an instance of the same authored actor. Use captures from the same pinned story data when comparing those claims.
- `collisions` contains duplicate or conflicting explicit identity claims. It retains the affected IDs and all reasons without choosing an owner. A mismatched catalogue section or conflicting explicit aliases invalidate the match. A section can validate a story claim. A section by itself contributes no identity.
- `oneSided` records explicit claims only one frame observed. `withoutSharedEvidence` counts rows without an explicit story tag or stable ID. Legacy workers emit fewer or no tags, and a population sample covers bound entities on the loaded level. Either frame can omit an actor that still exists offline.
- `localOverlaps.mailboxKeys` and `localOverlaps.engineIds` show reuse of local identifiers. They contribute no identity links. A mailbox-key `identity-conflict` means both rows make claims that cannot be joined cleanly. `unresolved-overlap` means at least one lacks independently comparable evidence.

A successful command exits zero even when the report contains differences or collisions. An unreadable, changing, malformed, oversized or aliased input fails with a nonzero exit status. The harness reads population frames only. Native save packets, worker ownership, other maps and full ALife state remain outside the observation.

## Label a captured frame

For dynamic entities, a harness can wrap the original population text and attach stable IDs from a trusted export or durable server mapping. Put the envelope in a separate capture file outside the worker. The map and worker identify the capture. Each `identities` entry must refer to an exact row ID in that frame.

```json
{
  "format": "zonem-world-population",
  "version": 1,
  "worker": "first-cordon",
  "level": "l01_escape",
  "population": "1\nn e17_200 0 0 0 0 1 s sim_default_stalker_0 actors/stalker -\nEND\n",
  "identities": [{ "id": "e17_200", "sharedId": "playtest-squad-a.member-1" }]
}
```

Use the same `--left` and `--right` flags for labelled files. A supplied CLI label must agree with its envelope. Use an empty `identities` array when adding capture metadata alone. The stable IDs are caller assertions and the tool checks their consistency across the two observed frames. Keep the durable owner, member roster and native save evidence alongside the comparison when diagnosing a transfer. [ALife ownership audit](alife-audit.md)

```powershell
node --test test/world-diff.test.mjs test/population.test.mjs test/migration.test.mjs
```

## Independent Cordon captures

Two separately started Cordon worlds reported 53 and 43 active rows at their respective final samples. Seven pairs shared authored story identities. All seven differed in heading and four differed in position. None of the remaining rows could be matched by shared story evidence. These observations compare independent worlds at different points in time. They do not measure drift from a common checkpoint or prove that unlabelled rows are unique.
