# Paired game installations

Run `pwsh -File harness/prepare-pair.ps1` from the repository. PowerShell 7 and an installed stock Anomaly 1.5.3 at `.local/Anomaly` are required. The script verifies the official Monolith 2026.12.26 release archive against its SHA-256, downloading it to `.local/monolith.zip` if absent.

The resulting `.local/pair/alpha` and `.local/pair/bravo` have separate executable files, configuration, gamedata, saves, logs, settings and shader caches. Stock database archives are shared as hard links and must be treated as read-only: modifying one in place also modifies the stock installation and the other copy. The release overlay is copied independently. No stock settings or shader cache are copied.

If present, the stock `zonemfixture` save files are copied into both installations. Otherwise the stock `player - autosave` files are copied under that name. If neither exists, start a fresh game. The script never starts the game.

Rerunning the script leaves marked installations untouched, including their saves and settings. It refuses to overwrite an existing unmarked alpha or bravo directory. To rebuild an installation, first back up anything needed and explicitly remove that installation directory yourself.

## Running the automated test

Run `npm run pair -- --preflight` to check the two folders, then `npm run pair`. The harness defaults to the named fixture if both copies exist, otherwise it starts fresh games in Rookie Village. Use `--fresh` to force the latter. Use disposable profiles. The test positions both characters in a specific room in Cordon. Other maps or arbitrary saves are unsuitable. Two simultaneous DX11 processes require substantial memory and a graphical Windows session.

The runner starts one temporary headless server and two distinct game processes. It controls each game through its own mailbox and waits for both to report live actors. It verifies the network view and the Monolith model transforms on both sides, including an upright head-to-foot span, a change of heading, movement and return for each player, and removal after one client quits. The survivor must also exit cleanly. A deadline or client failure fails the pair. The default run requires a new screenshot from each instance. `--no-screenshot` skips that step.

Inspect `artifacts/pair-*/report.json` for the per-check actor and model readbacks. The alpha and bravo directories contain logs, screenshots, process IDs, and individual results. Images still need visual review for occlusion, lighting or animation errors. These artifacts stay local.

## Testing extracted packages

Use two separate, disposable [launcher](launcher.md) folders after installation and one extracted [server](dedicated.md) package. Point the harness at the directories containing the launchers. Never use a personal play profile.

```sh
npm run pair -- --fresh --alpha E:/Test/A --bravo E:/Test/B --server-package E:/Test/Server
```

This mode uses the server core from the extracted server package, each launcher's own bridge and the two installed games. It requires both installed scripts to match the checkout. It supplies temporary accounts, a random port, an in-memory database and test startup settings. The launcher UI, account provisioning and normal menu path are separate checks.

### Verified package run

Two independent archive imports of Anomaly 1.5.3 with Monolith MT 2026.12.26 started fresh DX11 games in Rookie Village on one Windows machine. The test passed 19 checks, including two screenshots, two-way motion, facing and removal on departure. The server processed 165 moves with zero rejections and both clients exited with code 0. The separate save-based run passed the same 19 checks. The two screenshots showed the standing character model at approximately two metres in a dark room. This exercise does not measure multiplayer capacity or test an internet connection.
