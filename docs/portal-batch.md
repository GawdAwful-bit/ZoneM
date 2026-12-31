# Remaining stock portal geometry

The offline batch fills gaps in a prior [geometry catalogue](geometry-catalogue.md) from pinned local Anomaly 1.5.3 archives. The defaults use `.local/public-alpha/Game/db/levels`, `.local/unpacker/converter.exe`, `.local/mapdata8`, and the completed surface batch under `.local/geometry13/stock-surface`. The only writes are to the new output directory, which defaults to `.local/portal-batch`. Run on Windows with Node.js 24.

```powershell
node harness/portal-batch.mjs
node harness/portal-coverage.mjs --geometry-root .local/portal-batch --output .local/portal-batch/portal-coverage.json
node harness/portal-batch-audit.mjs .local/portal-coverage-46-final.json .local/portal-batch/portal-coverage.json .local/portal-batch/combined-coverage.json
```

The third command uses the prior surface audit. To reproduce it, run `node harness/portal-coverage.mjs --output .local/portal-coverage-46-final.json` if that file is absent. Choose a different new path when repeating a run. The first command accepts `--archive-dir`, `--baseline`, `--converter`, `--output`, or `--portal-dir`. Positional engine-level IDs select an explicit subset from the pinned game graph. With no IDs, the batch selects maps without passing geometry in the baseline report.

The batch verifies each archive's size and SHA-256 against the launcher manifest. It runs one converter at a time with a 30-second timeout per file, requests only `level.ai` and `level.cform`, and reads the requested map's output subdirectory. It checks the graph GUID and node count against `all.spawn` and compares both extracted files with their stored archive bytes before calling the production geometry loader. `fake_start` is in the shared `levels.db0` archive. Verified pairs go under `levels/<engine-level>` and converter logs and failed extractions stay under `work/<engine-level>`. A failed map produces a reason in `report.json`, the batch attempts the remaining maps, and the command exits nonzero.

The audit checks the new endpoints through production geometry. The combined report joins matching records from the two audit files and recomputes route status and coverage from the endpoint samples. It rejects disagreements in map identity, authored records or shared samples. This allows routes between surface and underground maps to be verified without copying either geometry batch.

## Evidence

The batch extracted all nine underground maps and `fake_start`. On all ten maps the production loader accepted the graph and mesh, and a static wall segment blocked movement and sight in both directions. The combined report covers all 34 stock maps. All 82 scripted routes passed catalogue lookup and endpoint geometry, and all 124 native changer records passed static endpoint geometry. The tests include failure cases for a mismatched graph, wrong collision bytes, ambiguous archive data and incompatible endpoint evidence.

```powershell
node --test test/portal-batch.test.mjs test/portal-coverage.test.mjs test/portals.test.mjs test/geometry-catalogue.test.mjs test/catalogue.test.mjs
```

The results cover static geometry and authored placements. Underground worker startup, native trigger contact, route discovery, quest conditions, and real client transitions still need live evidence. Production route policy stays with the [stock portal catalogue](portals.md).

## Reference comparison

- CoP PvP uses `game_sv_mp::CheckPlayerMapName` to compare the client against the match map. `game_sv_mp::ReconnectPlayer` sends `M_CHANGE_LEVEL_GAME` and `CLevel::ClientReceive` reconnects the peer. The match selects a shared map. [Server map check](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L416) · [Client reconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L364)
- xrRazom's `xrr_level_handle_peer_request` checks the GVID and transition state before forwarding the request to the host level. The host sends landing data in `LOAD_LEVEL`, leaves the old level and clears peer readiness. The peer stores the pending join and ends its previous replicated world before reload. This is a shared host-level transfer. [Host flow](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L684-L706) · [Peer flow](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_join.cpp#L625-L648)
- Pinned Monolith reads `level.ai` through `CLevelGraph`, installs the level collision through `IGame_Level` and `CLevel::Load_GameSpecific_CFORM`, and passes authored coordinates and vertices through `CLevelChanger::feel_touch_new`. ZoneM keeps independent level workers and an offline production parser for their static geometry. The batch reuses stock archive and geometry formats and validates data identity before checking positions. [Level graph](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_graph.cpp#L23-L44) · [Collision load](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/IGame_Level.cpp#L131) · [Level changer](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L121)

For follow-ups, recheck all three engine paths and the current ZoneM path using the [reference guide](references.md) and [portal coverage comparison](portal-coverage.md). Run the targeted tests and update the roadmap or its linked evidence separately. Keep private stock data and installations outside Git and preserve upstream notices for any source later reused.
