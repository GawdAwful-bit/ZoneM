# Live ZoneM property checks

Use an isolated Windows PC with the matching b102 game and the current ZoneM community layout. Obtain permission to start the server. The test host uses UDP 49379 on all interfaces and host debug tools are enabled. Keep the stand off public networks. The harness does not advertise or alter firewall rules.

Prepare a fresh folder with PowerShell 7. The prepared layout argument is the file produced by **Prepare server layout**. The stand copies its game data and binaries. It points a directory junction at the original db archives. Leave those archives intact. Only the stand contains the probe.

```powershell
$d = ./tools/property-live/Prepare.ps1 -Layout PATH_TO_PREPARED_LAYOUT
node tools/property-live/run.mjs $d --allow-lan-49379
```

Use another PowerShell window with the same stand path for control. Wait for the current server.log session to reach @rl ready. Start two clients with the lines below. The initial automated run uses RayLink's character selection flag. A later run with --resume restores the last world and uses ordinary direct join. When reconnecting, replace a previous quit action with a new status action first.

```powershell
Add-Content "$d/control.txt" -Value 'alpha','bravo'
# After the players have entered the world
Add-Content "$d/control.txt" -Value 'coop_dbg money @alpha a=1000000','coop_dbg money @bravo a=1000000'
node tools/property-live/tour.mjs $d alpha l01_escape k00_marsh
$env:ZM_SITES='rookie_west|swamp_village_north_cottage'
node tools/property-live/tour.mjs $d bravo l01_escape k00_marsh
Remove-Item Env:\ZM_SITES
# Finish the stand even if an assertion failed
Add-Content "$d/control.txt" -Value 'stop'
```

Check the timeline and confirm the specific processes exited. The runner has a 30 minute limit. Use only disposable saves. Some game builds show their client windows during loading. For a full pass include l02_garbage, l04_darkvalley, l09_deadcity, l11_pripyat, y04_pole, zaton, l05_bar, l08_yantar, l10_red_forest, k02_trucks_cemetery, jupiter and pripyat. Run the owner first. Use ZM_SITES as a regular expression to select IDs for a visitor or a second pass. Exclude businesses owned by another identity from the owner check.

The driver sends real module requests from each client, uses the server's debug travel commands and captures engine screenshots. Review the images and logs in evidence. Check door alignment, gaps, occupants and the counter hint. Confirm the outsider is denied and moved outside after forced placement. Inspect the player's actual position after each teleport. A screenshot and nearby object counts cannot establish that all collision, locker transfers or every AI schedule work.

For a sale, give the owner one bread item with the test server's spawn_item command. Place both players beside a hired counter. Write a unique numeric sequence followed by a space, action and site ID to the appropriate appdata_PLAYER/action.txt. Wait for the matching line in results.txt after each action. Use view, stock, then view again after confirmation. Quit the owner, check the customer's view, purchase for 600 RU and verify physical delivery. Rejoin the owner and inspect view, withdraw and view. The probe uses product index 4 and the module's normal transaction channel. Keep all screenshots, identities, saves and logs local.
