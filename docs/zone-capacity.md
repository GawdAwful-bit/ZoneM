# Native zone capacity harness

Run from the ZoneM checkout on Windows with the Node version used by the
dedicated server. Use a quiescent, disposable, unpacked Monolith DX11 game
source and the pinned stock portal data. The output directory must be new and
its parent must exist.

```powershell
node harness/zone-capacity.mjs --source .local/garbage7 --portals .local/mapdata8 --root .local/cap12 --preflight
node harness/zone-capacity.mjs --source .local/garbage7 --portals .local/mapdata8 --root .local/cap12
```

`--preflight` reads the inputs and prints the stock arrival poses without
provisioning or launching workers. The full run provisions three private game
roots and starts the dedicated server and its native workers on this machine.
The provisioner can hard-link large stock database archives. Each worker has
its own mutable files and appdata. Use a fresh output path for each run. Keep
the source and portal data available for the duration.

The harness generates a private loopback server configuration with
`maxZoneWorkers=2` and native simulation persistence enabled. Four temporary
invite accounts use SQLite-seeded characters with stock portal arrival poses.
Their loopback sessions exercise admission without gameplay movement or a
client game.

- A Cordon session remains connected throughout. The first Garbage session
  starts the second worker, and a second Garbage session shares it.
- Agroprom gets `ZONE_UNAVAILABLE` while Garbage has a holder. The harness
  checks that Garbage keeps serving snapshots and Agroprom has not booted.
- After the Garbage holder leaves, a fresh Garbage session reuses the vacant
  resident worker. When that session leaves, Agroprom gets the available slot.
  Two further switches reload both evicted maps. The harness verifies advancing
  native population frames, exact character checkpoints, new ready events,
  save acknowledgements and SHA-256 checks. Reload evidence comes from the
  native command line naming the checkpoint or a persisted native entity ID
  and section shared across the two boots.
- Shutdown verifies that every worker lock is gone and that the final Cordon
  and Agroprom saves committed. The second saves on the evictable maps must
  point back to their first commits.

A `welcome` frame can arrive before the destination worker is ready. The
harness waits for a gameplay snapshot before treating a join as complete.
`--timeout-ms` sets the limit for each harness wait and defaults to 180000.
The dedicated server still applies its own worker startup and save limits.
The fixture sets the periodic snapshot interval to one hour so the
checkpoint chain measures evictions and shutdown during the expected run.

The run preserves its private worker roots, server and game logs, and
`report.json` under the output directory. The report records sampled worker
rosters, native frame counts, checkpoint stems and pass or failure details.
Keep the generated `accounts.json` private. The run measures capacity,
admission and checkpoint reuse at the scripted transitions. Physical portal
travel and performance under load require separate runs.

A Windows run with the packaged DX11 engine passed all stages. Garbage rejected eviction while occupied, then a new login reused it. The server evicted empty Garbage, loaded Agroprom and subsequently reloaded both from their own snapshots while Cordon stayed resident. These clients used the real network protocol without rendering player windows.
