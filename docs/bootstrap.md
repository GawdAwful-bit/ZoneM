# Fresh-game test bootstrap research

This is an untested candidate for a disposable Anomaly 1.5.3 installation. Use isolated game data, configuration and saves. Starting a new game can create or update files. Wait for valid `zonem/actor.txt` output rather than treating process launch as proof of success.

For the executable selected by the Anomaly launcher, try these engine arguments:

```text
-nointro -start "server(all/single/alife/new) client(localhost)"
```

Confirm the actual executable, working directory, filesystem configuration and quoting from the launcher and logs. The game must find its `all.spawn` and configuration. Inspect the log and require actor updates and a valid level name as the readiness signal. Startup can load a world without performing normal menu setup, so a crash or invalid starting state is possible.

An [Anomaly-derived menu script](https://github.com/RAX-Anomaly/Anomaly-Mod-Configuration-Menu/blob/main/gamedata/scripts/ui_main_menu.script) starts a new game using the same console command after unpausing and then closes the menu. Its normal New Game path first opens faction selection. Its debug F2 shortcut instead sets the `character_creation` values `new_game_test=true`, `new_game_difficulty=1`, `new_game_economy=1`, `new_game_faction=stalker`, and `new_game_loadout=device_pda_1`, saves them, and starts the game. This is an addon-derived script, not proof that stock 1.5.3 is identical. The direct command bypasses that shortcut and cannot be assumed to initialize those values. If it fails, inspect the installed menu script and use its debug shortcut or normal character-creation menu to create a test save; subsequent runs can try `-load <save>`. [OpenXRay's command-line reference](https://github.com/OpenXRay/xray-16/wiki/%5BEN%5D-Engine%27s-command-line-keys) documents `-start` and `-load` as console startup commands, but fork support may differ.

To attempt to skip the post-load key prompt, set `keypress_on_start off` in the test instance's `user.ltx` before launch, if supported by the selected executable. The [Anomaly modding reference](https://github.com/TheParaziT/anomaly-modding-book/blob/main/docs/references/engine/console-commands/general-game-console-commands.md) documents the toggle; an [addon description](https://www.moddb.com/mods/stalker-anomaly/addons/cycle-of-life-20) reports using the off setting and notes that it can persist. Preserve or isolate the original config and restore the prior setting afterward. Compatibility with stock 1.5.3 and other mods remains unverified. If it is unavailable or still pauses, a focused-window keypress may be supplied by the runner after detecting the actual prompt, with a timeout and logs; avoid blindly sending keys to the active application.

No `bootstrap.script` is supplied: the available references do not establish a safe early hook that initializes fresh character settings and starts a world exactly once in stock 1.5.3. An actor-update callback is too late to bootstrap a world that has no actor.
