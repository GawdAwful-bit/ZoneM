# Stock map catalogue audit

Run the audit on Node.js 24 with the locally extracted stock Anomaly 1.5.3 files. It reads the same pinned portal inputs as the server catalogue. It also reads the stock start locations, stock route-discovery script, and the level archives. The audit verifies archive hashes against the launcher's pinned content manifest, then checks the stored navigation and collision data in memory. [Portal extraction](portals.md)

```powershell
node harness/catalogue.mjs
node harness/catalogue.mjs --write-levels
```

The defaults are `.local/mapdata8`, `.local/Anomaly`, and the existing files under `.local/unpacker`. The CLI accepts `--portal-dir`, `--anomaly`, `--starts` and `--gates` to point to equivalent local input. The audit can take several minutes and processes one archive at a time. It emits one JSON report to stdout. The second command also creates the developer-only `.local/levels10.json` after full verification of the level archives. The write is exclusive so a rerun cannot replace an existing catalogue.

## Interpreting the report

- `routes` retains each directed stock route found by the production parser, with source prompt, same-map handoff, native trigger, destination, and LVID/GVID. `exactVertexPairs` records which pairs match the cross table. A usable route must resolve to its own arrival through the normal catalogue lookup, pass source prompt and handoff bounds, and permit a 0.25 m cardinal step at the arrival. The geometry result records an optional nearby navigation node and the authored height offset for diagnostics.
- `levels` lists incoming and outgoing usable route IDs and any geometrically or operationally blocked directions. The two-way surface set is the intersection of the maps reachable **from** Cordon and the maps that can route **back** to Cordon, following verified directed surface edges in both searches. Separate flags show reachability when underground routes are permitted. A map may be two-way reachable through several maps without a direct reverse at every crossing.
- `omittedSections` records scripted entries without a verified cross-map pairing and any disabled, conditional, or inline-position entries excluded by the production loader. A native or scripted path outside the currently supported parser rules can exist even when this audit reports no usable route.
- A route's `gate` shows the stock LTX enable setting, membership in the stock discovery table, and which default groups declare the route pair. The normal Stalker worker uses the general fallback group. The client-side stock prompt also considers persisted route discovery and the open-all-routes setting. Quest, faction, hostile area, timer, and save state remain live checks.
- `starts` shows stock location sections validated against the embedded cross tables and reports geometry evidence. `rejectedStarts` retains stock sections excluded by the exact vertex-pair or coordinate check. Menu preview names do not determine the engine map.

The generated map-keyed JSON has `nativeStart` and `travelFallback` records. Both contain the engine `level`, `x`, `y`, `z`, `levelVertexId`, `gameVertexId`, and `yaw`. A `stock-location-section` start can supply `new_game_map` directly. An `overlay-from-stock-arrival` start uses a deterministic `zonem_start_<level>` label and a verified arriving pose. The operator must first add an LTX section under that label to the **disposable worker's** `gamedata/configs/plugins/new_game_start_locations.ltx`, with `x`, `y`, `z`, `lvid`, and `gvid`. Keep all original sections. The authored arrival supplies `travelFallback` for controlled bootstrap or recovery. Ordinary travel still takes the source-specific destination selected by the server from the last accepted pose.

## Pinned stock results

All 34 game graph maps passed stock archive geometry verification, including `fake_start` in the shared level archive. All 82 directed routes returned by the production catalogue passed the route and geometry checks. Every destination LVID/GVID matched its cross table. The general discovery group declares 31 of these directions. The loader omitted 19 LTX sections without a verified scripted and native pair.

The two-way surface set has 21 maps. Fifteen have verified stock start labels and six have an arrival-derived start overlay.

| Engine level | Start overlay comes from |
| --- | --- |
| `l08_yantar` | Rostok → Yantar |
| `l10_limansk` | Dead City → Limansk |
| `l11_hospital` | Limansk → Hospital |
| `l12_stancia` | Pripyat → CNPP south |
| `l12_stancia_2` | Hospital → CNPP north |
| `y04_pole` | Cordon → Meadow |

Jupiter and Zaton have reachable arrivals but lack a verified return to Cordon. Outskirts (`pripyat`) lacks a verified incoming route and exposes an outgoing route to Lab X-8. Pripyat (`l11_pripyat`) is a separate engine map in the two-way set. The underground maps and `fake_start` remain outside this surface set. Under the exact start vertex-pair checks, `sakharovs_bunker`, `pole_bandit_base`, and `pole_stalker_village` were rejected.

## Running extra maps

Configure the dedicated Cordon and Garbage workers and point portalDir at extracted stock data as described in [map verification](map-verification.md). The optional agropromGame and darkscapeGame settings take separate provisioned Game paths. Provision one more private copy with worker.mjs setup under workerRoot for each additional engine ID. For example, this configuration expects workers/k02_trucks_cemetery and workers/l04_darkvalley next to server.cfg.

    additionalMaps=k02_trucks_cemetery,l04_darkvalley
    workerRoot=workers
    maxZoneWorkers=4
    persistSimulation=true

The server checks a directed route out and back through the configured maps. Set up intermediate levels before adding distant ones. Route validation does not prove that story conditions allow each crossing. The [worker registry](../src/maps.mjs) has 15 stock starts and six temporary starts based on stock arrivals. A temporary plugin exists only on the assigned private worker and an existing file is never overwritten.

Cordon stays active. The server starts the other maps on demand, shares a single startup per map and serializes cold starts. It reserves both ends of a pending trip until the new position is committed. At the limit, an unoccupied worker must finish a clean shutdown before another can start. With all slots occupied the server declines the crossing. A failed save quarantines that slot. Choose enough slots for occupied maps plus a spare when crossing out of the last occupied non-Cordon map.

The [live startup harness](../harness/levels.mjs) observed valid populations on all 17 newly configured surface levels in 13.59 to 21.83 seconds per map on the development PC. Cordon, Garbage, Agroprom and Darkscape had already passed separate worker starts. These were sequential boots. Real client travel across every route, consistent offline ALife across separate processes and independent hardware budgets remain open.
