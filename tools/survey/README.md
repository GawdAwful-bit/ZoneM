# ZoneM terrain survey

This offline tool reads local Anomaly files. It produces a searchable review page, a profile and site index, and a separate set of raw terrain detections. It never creates a deed or changes a game installation.

Run with Node 24 and an extracted Anomaly 1.5.3 data set. Pass the parent folder of the individual level folders, the spawn file, the unpacked configs folder and a fresh output directory.

```powershell
node tools/survey/scan.mjs PATH_TO_LEVELS PATH_TO_ALL.SPAWN PATH_TO_CONFIGS .local/survey
node tools/survey/repairs.mjs PATH_TO_LEVELS/l01_escape
node tools/survey/catalog.mjs
node tools/survey/verify-sites.mjs PATH_TO_LEVELS PATH_TO_ALL.SPAWN .local/survey/spaces.json
$env:ZONEM_SURVEY_CONFIG_ROOT = "PATH_TO_CONFIGS"
node --test tools/survey/*.test.mjs
```

Open `index.html` locally. `survey.json` contains the evidence shown in the viewer. `spaces.json` contains the raw geometry detections. Keep these files private and out of game packs and Git.

## Repeat the review

[Regional decisions](review) use zero-based indices in the original 315-space scan. The viewer and offline checks verify the ordered maps and coordinates before using those indices. A scan with different coverage needs its own review. Stall points sometimes sit beside the reviewed structure to preserve a public room.

Run `node tools/survey/catalog.mjs --write` after editing the records. This rebuilds the generated parts of the two Lua tables, clerk jobs and location guide. The check without `--write` detects drift. Never reuse a deed ID. Re-export after updating package and set versions.

The site check compares entrances, lockers and service posts with local floors, headroom, navigation, nearby stock objects and waypoint samples. For the 14 additional homes it projects the model bounds against static wall slices on a 5 cm grid between 15 cm and 2.35 m above entry height. It fails if an uncovered horizontal span exceeds 10 cm. The search extends from 15 cm inside the private boundary to 1.1 m outside it. Adjacent private rooms can share an opening. These limits can miss corner gaps and unrelated objects can mask a breach. Check appearance, physical collision and dynamic NPC movement in game.

## Which places qualify?

* Start with recognizable houses or apartments. A residential settlement name is a lead. Verify a coherent living area, a usable entrance from a public route and a safe storage point. Exclude ruins that need rebuilding, industrial sheds, tunnels, faction facilities and shared shelters.
* Check NPC beds, camps, patrol paths, emission shelters, stashes, quest triggers and trade access. Overlapping sites remain public until the conflict is resolved. Inspect the entire proposed boundary in game, including other floors, dynamic doors, player-sized holes and approach routes.
* Businesses are independent. An exact named trade job and walk path can locate a trader. Its waypoint is only a starting point for inspection. Preserve quest givers and public services. Review faction restrictions, dialogue, repeatable jobs, trading and the resident's other duties before considering a buyout.
* Add only reviewed sites with stable keys to the corresponding package. No automatic price, ownership, new NPC or interaction follows from a scan. Check doorway, entry, exit, locker, service post and repair placements against the navigation and collision data.

## What the scanner can see

The scanner reads the v10 graph, v128 object packets and named paths in `all.spawn`. Cross-map paths keep each map's points. Unknown graph references remain unresolved. The NPC index connects profile XML, spawn sections, LTX jobs, trade configuration, dialogue definitions and task references. Conditional offers, Lua-generated interactions, current simulation schedules and active quests require runtime checks.

On levels with both v10 navigation and v4 collision, the terrain pass groups adjacent walkable cells below overhead surfaces. It screens for headroom, floor changes, enclosure and approximate footprint. Openings in the roof can split one building into several components. A scan result can also be a covered outdoor space. Overlap alerts compare nearby spawn origins and waypoint samples with each footprint. They cannot prove the absence of trigger volumes or moving NPCs. Ten levels had spawn metadata only in the first local run.

The Rookie Village repair check samples each outside wall every 2.5 cm from floor height to 2.4 m. It projects configured box shapes for the five stock models onto the wall planes. A clear result is a fit check. It does not simulate actor motion, projectile penetration, placement drift, collision between panels, dynamic objects or replication. Inspect a disposable world before enabling the updated module on an established server.

## Security checks

Run `node tools/survey/security.mjs LEVELS ALL.SPAWN MESH_ROOT [MESH_ROOT...] --strict` with extracted stock level folders, the spawn file and the directories containing dynamics. Use `--json` to collect positions for follow-up. This reads skeletal collision boxes and checks lines through the walls and roof as well as wider approaches and nearby climbable objects. It does not predict penetration damage or a player’s exact movement. Use the [disposable harness](../property-live/README.md) to check the reported positions in game.
