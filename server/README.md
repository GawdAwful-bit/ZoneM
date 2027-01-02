# ZoneM Freeplay server

The [RayLink-Coop fork](https://github.com/GawdAwful-bit/ZoneM-RayLink) is pinned as the [RayLink submodule](RayLink). The [policy commit](https://github.com/GawdAwful-bit/ZoneM-RayLink/commit/f9664f0ad6c3d22c54b91d06968f3a95f6e46a7a) changes two server scripts. The native engine, network protocol, save format, job offers, payout and repeat timers are unchanged.

## Prepare a dedicated world

1. Use a standard unpacked RayLink b102 installation or let ZoneM build one from Anomaly 1.5.3. Keep a backup of existing worlds. On the host, open **Settings → Hosting tools** and choose Freeplay or a module set. Share required [mods](../modules/README.md) through the listing or private invite.
2. On the server PC choose **Prepare server…**. Select the game's original `fsgame.ltx` for a new server or an existing dedicated layout such as `fsgame_server.ltx`. ZoneM creates a separate `run_zm_…` folder. Its local directory junctions reuse the engine, game archives and persistent data while exposing the selected files under `gamedata`. Keep the original game and folders in place. The default appdata path becomes `appdata_zonem_server`. An existing custom appdata directory stays as configured.
3. For a new world, create the server appdata directory if needed and copy [coop_new_world.ltx](coop_new_world.ltx) there. Edit the title and faction as desired. Never point the server at player appdata. For an existing world, skip creation and use the load command below.
4. From the **run_zm_…** directory displayed by ZoneM, substitute the filename displayed by ZoneM for LAYOUT.ltx in the RayLink command. Choose the UDP port you want. Starting the server may expose its UDP listener on all interfaces.

For **business**, **housing** or **community**, copy [zonem_properties.cfg](zonem_properties.cfg) to the server appdata directory to customize charges. Set `npc_commission_percent` to a whole percentage from 0 to 100. Only sales handled by a clerk at a player-owned shop incur commission. Each property tax is independently disabled at zero, including repossession. All rates default to zero. Restart after edits. See the [payment and grace rules](../modules/packages/zm_estate/README.md).

First creation only

```powershell
.\bin\AnomalyCoopDX11AVX.exe -fsltx LAYOUT.ltx -coop_dedicated 27960 -coop_new -coop_stage coop_new_world.ltx
```

Continue the latest world

```powershell
.\bin\AnomalyCoopDX11AVX.exe -fsltx LAYOUT.ltx -coop_dedicated 27960 -coop_load last
```

The launcher prepares files only. It does not start a server, open a port, change the firewall or publish a listing. For a regular upstream server choose **Stock RayLink** on the client. That selection never modifies the rules of a ZoneM server.

## Policy

The dedicated role clears stale story startup settings, ignores requests to enable story and stores freeplay in the world record. The Anomaly new-game path then sets its normal story-disabled flag. The server's save admission check refuses campaign, unreadable, ambiguous and player-hosted records. No campaign save is silently converted.

The dedicated task admission check uses RayLink's main-story IDs and Anomaly's storyline metadata. It preserves faction-change tasks and lets ordinary work continue through RayLink's normal checks. An NPC may still have prerequisites, cooldowns or no available jobs. Some story tasks also have timers. A timer alone is not a reason to enable an otherwise disabled story task.

## Development

Clone ZoneM with `--recurse-submodules` or run `git submodule update --init`. Keep the pinned fork and launcher edit list synchronized. Use `node server/delta.mjs --write` after committing the fork, then `node server/delta.mjs` to verify. The launcher applies only those edits to the exact b102 inputs inside isolated layouts. It verifies both output hashes and refuses an unfamiliar input.

Run `npm ci --prefix server/checks --ignore-scripts` and `node server/checks/freeplay.mjs`. The optional argument is a local unpacked Anomaly 1.5.3 `configs/misc/task` directory. It checks the ZoneM admission rule against actual task metadata, including inherited timer values. The check does not run a game or simulate completing missions.
