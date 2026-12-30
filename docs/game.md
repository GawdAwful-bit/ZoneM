# Unattended game test

Use a disposable Windows install of [Anomaly 1.5.3](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153), unpacked at `.local/Anomaly`. Keep ordinary play and test profiles separate. The engine can write logs, settings, caches, and saves. Do not start another instance against this installation during a run.

On Windows, `pwsh -File harness/install-game.ps1` uses 7-Zip and the ModDB download page to provision this folder. Allow about 28 GB for the archive and unpacked files plus additional space for shaders and logs. The script checks the release size and published checksum before extraction. It can also use the archive placed at `.local/Anomaly.7z`.

```sh
npm run game -- --preflight
npm run game
npm run game -- --root E:/AnomalyTest --save test01 --timeout 240
```

The default executable is `bin/AnomalyDX11.exe`. Select a different stock binary with `--exe AnomalyDX9.exe`. The optional save name is the stem of a file in `appdata/savedgames` and must use letters, digits, underscores and hyphens. Without a save, the harness requests a fresh game. Preflight checks for installation files and conflicting bridge files. It cannot validate game compatibility.

The runner stages the addon and a temporary test configuration. It starts a private server and a game process, reads a live actor, places a synthetic scout three metres away and requires observation in both directions. It checks the movement acknowledgement, requests a probe, captures a screenshot and requests a clean exit. `--no-screenshot` skips image capture. A screenshot command acknowledgement alone cannot pass the screenshot check. The default scenario timeout is 180 seconds plus up to 15 seconds for clean shutdown. On failure the harness terminates only its spawned game process.

On a [fresh start](bootstrap.md), the test asks the local actor to step half a metre and return. The scout must observe the actual changed and restored positions through the server, within one centimetre of Lua's reported X coordinate. Collision correction can shift the requested destination. The permitted forward displacement is 0.25–0.85 metres and the return must be within 0.2 metres of the start. Save-based tests skip this step to avoid repositioning an actor in an unknown environment.

The scout then disconnects. The game must acknowledge an empty peer list before a replacement joins. The runner checks that the new peer reaches Lua before capturing the image.

Look under `artifacts/game-*/` for the JSON result, new logs and screenshots. These files can include machine-specific details. Keep them local. The harness removes its flag, mailbox files, temporary settings, and its own addon on normal cleanup. On a new game the harness temporarily stages `gamedata/configs/axr_options.ltx` and restores any prior copy. If the runner itself is forcibly terminated, check for leftover files and restore `axr_options.backup` from that run if present.

`npm test` also runs the scenario against a Lua 5.1 fixture with mocked game APIs, real mailbox files and TCP connections. This covers the bridge when a game is unavailable. It cannot establish compatibility with a particular engine build.

## Live verification

Stock Anomaly 1.5.3 DX11 passed the fresh Cordon scenario and a second run from a saved game. The fresh run recorded 77 actor samples. The synthetic scout observed 0.632 metres of forward displacement and the return. Both runs detected the scout's departure and the replacement ranger, produced screenshots and exited with code 0. The HUD showed the replacement three metres away. Only one real game process participated in each run.

Startup can be sensitive to renderer settings and driver state. One earlier DX11 run failed compiling a shader with X3536, and a DX9 attempt timed out before the playable level. Check the per-run log and the last actor sample when diagnosing a failure. Do not count a launch, a command acknowledgement, or a sample from `fake_start` as a pass.
