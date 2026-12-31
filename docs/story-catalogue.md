# Stock story actor catalogue

`src/story-catalogue.mjs` exports `stockCatalogue` in the registry's
`{ home, section, scriptStoryId }` format. It covers 68 stock Anomaly
1.5.3 actors across 13 of ZoneM's 21 supported surface maps. The home map
is the actor squad's authored starting placement in standard simulation.
The catalogue contains identifiers only and has no runtime asset dependency.

## Reproduce the audit

Use locally extracted Anomaly 1.5.3 configs and the original `all.spawn`.
The verifier checks the same stock spawn SHA-256 as `harness/catalogue.mjs`.
Both inputs are read in place. Use `--discover` to print the derived
entries and the squad and smart terrain IDs that support each entry.

```powershell
node harness/story-catalogue.mjs .local/unpacker/config/configs .local/mapdata8/spawns/all.spawn
node harness/story-catalogue.mjs .local/unpacker/config/configs .local/mapdata8/spawns/all.spawn --discover
node --test test/story-catalogue.test.mjs
```

The tests run without Anomaly. The real-input test uses those local paths
when present, or `ZONEM_STOCK_CONFIGS` and `ZONEM_STOCK_SPAWN` when supplied.

### Evidence per actor

1. Follow the stock `creatures/spawn_sections.ltx` includes. Require a
   unique, explicitly declared script `story_id` on a stalker actor
   section and the ordinary stock custom-data path. Stock registration
   resolves this property through `story_objects.script`. Squad story IDs
   have their own registry entries and cannot stand in for actor IDs.
2. Find the actor exactly once across the fixed and random members of the
   stock squad definitions. Fixed members qualify. A random roster qualifies
   only if its sole choice is that actor and its size is always one.
   Require one authored starting instance of the squad in
   `misc/simulation.ltx`. The stock `sim_board.script` starts the squad at
   that section's named smart terrain and `sim_squad_scripted.script`
   creates the actor. A respawn of the same squad must be at the same smart
   and guarded by the absence of the existing story squad.
3. Resolve the named smart terrain from the pinned spawn packet through
   its game vertex into the embedded game graph. Confirm the smart's
   referenced config and any explicit spawn vertex or first patrol waypoint
   are consistent with that level. A section prefix alone carries no map
   authority. The verifier also checks for an existing preplaced entity
   using that actor section.

The three requested actors are all on Cordon. The military mechanic name
and the trader squad name illustrate why the terrain and game graph are
part of the proof.

| Actor section and script story ID | Squad section | Smart terrain |
| --- | --- | --- |
| `army_south_mechan_mlr` | `army_south_mechan_mlr_squad` | `esc_smart_terrain_3_16` |
| `esc_3_16_military_trader` | `esc_3_16_military_trader_squad` | `esc_smart_terrain_3_16` |
| `esc_main_base_trader_mlr` | `escape_main_base_trader_mlr` | `esc_smart_terrain_5_7` |

The four pilot actors are retained. `zat_b7_bandit_boss_sultan` resolves to
`l04_darkvalley` through `val_smart_terrain_7_5`.

| Home map | Verified actors |
| --- | ---: |
| `k00_marsh` | 7 |
| `k01_darkscape` | 2 |
| `k02_trucks_cemetery` | 2 |
| `l01_escape` | 7 |
| `l02_garbage` | 3 |
| `l03_agroprom` | 5 |
| `l04_darkvalley` | 5 |
| `l05_bar` | 14 |
| `l07_military` | 7 |
| `l08_yantar` | 6 |
| `l09_deadcity` | 5 |
| `l10_red_forest` | 2 |
| `l11_pripyat` | 3 |

No actors met these criteria in `l06_rostok`, `l10_limansk`, `l10_radar`,
`l11_hospital`, `l12_stancia`, `l12_stancia_2`, `l13_generators` or
`y04_pole`. The audit covers actors with stock authored starting squads.
Quest-spawned actors, native-only static actors, general simulation NPCs,
and other game modes require separate proof.

## Registry integration

Use the array as the catalogue input to `openMigration`. A database
seeded with the four-actor pilot requires an additive schema-data
migration before using the full array. Verify the existing catalogue
identities and homes, then insert missing entries in a single transaction
with their authored home as initial owner and revision 1. Preserve the
existing owner, revision and pending lease for every existing identity.
The registry currently rejects a changed catalogue at open time.
