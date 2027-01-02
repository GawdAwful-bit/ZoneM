# Live ZoneM property checks

Use an isolated Windows PC with the matching b102 game and the current ZoneM community layout. Obtain permission to start the server. The test host uses UDP 49379 on all interfaces and host debug tools are enabled. Keep the stand off public networks. The harness does not advertise or alter firewall rules.

Prepare a fresh folder with PowerShell 7. The prepared layout argument is the file produced by **Settings → Hosting tools → Prepare server…** in the generated `run_zm_…` directory. The stand copies its game data and binaries. It points a directory junction at the original db archives. Leave those archives intact. Only the stand contains the probe.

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

## Security and persistence rounds

Use the same disposable save for all rounds. The following split matches the test world. For this ownership split, Alpha owns Cordon, Meadow, Dead City, Pripyat and Zaton. Bravo owns Garbage, Dark Valley and the Swamp. Acquire the homes first with the normal tour. Make sure each counter has an active deed and its clerk. Leave both players outside the counters.

Each tour command drives one client. Both roles can run concurrently from separate shells on the same stand. Keep each player's action file under a single driver's control. Run the security round with the **other** player's route.

```powershell
$west = 'l01_escape','y04_pole','l09_deadcity','l11_pripyat','zaton'
$south = 'l02_garbage','l04_darkvalley','k00_marsh'
Remove-Item Env:\ZM_SITES -ErrorAction SilentlyContinue
$env:ZM_AUDIT = 'security'
node tools/property-live/tour.mjs $d alpha @south
node tools/property-live/tour.mjs $d bravo @west
```

Security uses four heights and 180 directions from each entrance, with a reverse check for one-sided geometry. It fires three low-power FMJ probes at each door. An impact confirms material contact. Timber can still pass a slowed projectile. Each upper drop must land above the protected volume or be ejected. A lower drop must be ejected. Inspect the resulting coordinates. These are controlled placements, not human traversal tests.

For the original Cordon roof regression, drop an actor at (-203.13, -13.38, -163.23) after the repairs have loaded. Expect the actor to settle on the boards above the room. Send a numeric nonce followed by `fire rookie_west roof` through that player's action file for the downward shot. The matching Swamp check is `fire swamp_village_north_cottage corner`. Run `sweep` again after any geometry change.

```powershell
# Start with no bread in the test lockers and supply both owners.
Add-Content "$d/control.txt" -Value 'coop_dbg spawn_item @alpha sec=bread n=12 at=inv','coop_dbg spawn_item @bravo sec=bread n=5 at=inv'
$env:ZM_AUDIT = 'deposit'
node tools/property-live/tour.mjs $d alpha @west
node tools/property-live/tour.mjs $d bravo @south
$env:ZM_AUDIT = 'ladder'
node tools/property-live/tour.mjs $d alpha l04_darkvalley l02_garbage
node tools/property-live/tour.mjs $d bravo l09_deadcity
Add-Content "$d/control.txt" -Value 'stop'
```

Wait for a clean server exit. Run the stand with `--allow-lan-49379 --resume`, reset both action files to fresh status commands, and start both clients. Leave the files in evidence in place. The harness checks native item and box IDs and balances on each side of each transfer. If a round stops, inspect the balances before retrying. Limit retries to the remaining sites using ZM_SITES.

```powershell
$env:ZM_AUDIT = 'retrieve'
node tools/property-live/tour.mjs $d alpha @west
node tools/property-live/tour.mjs $d bravo @south
Remove-Item Env:\ZM_AUDIT
node tools/property-live/verify.mjs $d --lockers-only
node tools/property-live/shifts.mjs $d --advance-clock
node tools/property-live/verify.mjs $d --cycles
Add-Content "$d/control.txt" -Value 'stop'
```

When simulating several days, launch the disposable stand with `--isolate-clock`. It turns off emissions and psi storms using the dedicated world’s own settings. The change persists in that test save. A running emission can otherwise down both shoppers during an accelerated clock jump, including with the debug god flag. To start from an earlier paired autosave, use `--resume --save=NAME` with the stem of the two files in the stand’s savedgames directory.

The paired shift run changes the shared game clock across six days. Two clients work through six counters each. At each station, both must confirm two consecutive samples of a single visible clerk and an open NPC-run shop at 06:05, 13:05 and 23:05 before the next advance. This does not advance the real clock used by taxes. Use `ZM_AUDIT=shifts` with the regular tour for a local spot check without advancing time. Run one complete sequence per fresh evidence directory.
