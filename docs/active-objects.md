# Active-object scheduling and distant combat

At the [pinned Monolith revision](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level.cpp#L1064-L1067), multiplayer sets `rsDisableObjectsAsCrows` during level updates. The [object list](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/xr_object_list.cpp#L227-L236) then selects the full active list. Single-player normally uses a smaller update list. [Object updates](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrEngine/xr_object.cpp#L394-L419) take camera distance and recent visibility into account, along with explicit and scheduled requests. A distant NPC can still update and fight in single-player.

ZoneM can opt a patched hidden worker into the multiplayer list. The flag is off by default. This only changes the active object update workload. It leaves the ALife game type, level registry, AI scheduling and gameplay scripts in place. It does not enable [stock multiplayer packet broadcast](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/xrServer.cpp#L375-L398) or bring every offline squad online.

## Repeatable native comparison

Use a disposable Game with the patched worker binary, a closed test worker with a committed Cordon checkpoint, and stock Cordon geometry. Choose two unused output paths outside both inputs.

~~~powershell
node harness/native-duel.mjs --live --source GAME --checkpoint STOPPED_WORKER --root NEW_CONTROL --geometry CORDON
node harness/native-duel.mjs --live --source GAME --checkpoint STOPPED_WORKER --root NEW_ACTIVE --geometry CORDON --active
~~~

Both runs provision their own worker. The harness verifies hashes for the selected native world and its script state. It copies only that generation, leaving the stopped source unchanged. It looks for an armed stock bandit and an armed stock military patrol at least 200 metres apart. Two simulated participants use normal combat targets and server-validated PM rays from nearby visible graph nodes. The 35-second observation records each attempted ray, minimum observed NPC health and native return hits. A run needs acknowledged routing from both groups, no crossed or duplicated hits, and the expected worker log evidence. Check the world and script fingerprints, actors, positions and first-hit times in each duel.json. Random AI decisions can still differ after load. The simulated participants stay alive throughout. Hits here are routing evidence only.

For real player health and acknowledgment, use the [paired playtest](playtest.md) with --native --dual --patrols STOPPED_WORKER --worker GAME --geometry CORDON. The worker is provisioned under the private report folder. The two-bandit test remains separate and uses --dual --ballistic. It checks for two clusters before starting clients and requires at least 200 metres between the actual encounters. Actors can move or decline to engage. Inspect the report before drawing conclusions about missed or misrouted attacks.

## Baseline observations

A hidden worker with the original update path observed a bandit group and a military patrol about 403 metres apart. Over 35 seconds the two simulated players received seven and 39 native strikes respectively, with both encounters producing hits in overlapping time intervals. These probes stay alive, so the counts do not represent a normal player's survival time.

On a two-client run using the same checkpoint, both games spent real rounds and both host NPCs lost health. Only the bandit encounter produced confirmed player damage. The soldier started this encounter on a different floor from the earlier trial. The paired test failed its return-fire requirement. Starting from the same save does not keep patrol timing, positions or AI decisions identical.

The repeat with revised shot obstruction recorded 11 attack events on the selected bandit and none on the selected soldier, although both took damage. The first client dropped to 5% health. The other stayed at full health. Both targets initially registered near their assigned players. These observations indicate where to investigate target acquisition. They do not establish why the soldier failed to fire.

The reports separate attempted player shots, minimum observed NPC health, the change in the selected NPC's attack counter, and confirmed hit receipts. The counter can include attacks on other targets and can group nearby events. Only native hit receipts count toward success.

## Multiplayer workload comparison

The [experimental worker build](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52905799768) passed its pinned source checks and compiled for x64 DX11. The same binary ran twice with the same checkpoint pair, stock geometry, two simulated participants and selected NPCs. Only the run with the additional flag logged the full active-object marker.

| Worker setting | Bandit group hits | Military group hits | CPU seconds per elapsed second | Peak working set |
| --- | ---: | ---: | ---: | ---: |
| Original update list | 12 | 0 | 0.31 | 1,998 MiB |
| Full active-object list | 0 | 0 | 0.30 | 1,985 MiB |

The hit counts cover 35 seconds. The CPU and memory samples cover approximately 28 seconds of each encounter on a shared Windows development machine. The CPU column uses the worker's total process CPU time divided by wall time. These single observations cannot establish a performance difference. Neither run passed the requirement for both groups to hit their own targets. Keep the option off by default. A successful proof will need repeated encounters with both simultaneous targets taking verified damage.

An initial two-client replay with the full list failed before combat. The test could not find an unobstructed approach to the soldier using 15-degree increments. A finer five-degree fallback found a valid location in the recorded frame. It uses the same eight-metre range, walkable-node lookup, visibility check and 200-metre encounter separation.

## Two-client patrol result

A subsequent run on the experimental worker with full active-object updates confirmed in its engine log passed all 92 paired checks. Two actual DX11 games connected to one private server on the same PC. The selected bandit and soldier started about 394 metres apart. Each game saw only its local encounter. Both NPCs lost health and each selected NPC registered five attack events. The first client received six hits from three members of the bandit group, acknowledged sequence 6 and reached 5% health. The other received seven from the soldier, acknowledged sequence 11 and reached 67% health. The harness observed no duplicate or crossed strike IDs. Both clients and the worker exited cleanly.

This demonstrates that both groups can return fire in a single run. The earlier failures prevent attributing success to the update list or treating this as repeatable. The experimental binary is separate from the 0.6.1 packages. The next comparisons should include different checkpoint pairs, the original update list, and the separate two-bandit scenario.
