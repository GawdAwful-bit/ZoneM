# Unattended game test

Use a disposable Windows install of [Anomaly 1.5.3](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153), unpacked at `.local/Anomaly`. Keep ordinary play and test profiles separate. The engine can write logs, settings, caches, and saves. Do not start another instance against this installation during a run.

```sh
npm run game -- --preflight
npm run game
npm run game -- --root E:/AnomalyTest --save test01 --timeout 240
```

The default executable is `bin/AnomalyDX11.exe`. Select a different stock binary with `--exe AnomalyDX9.exe`. The optional save name is the stem of a file in `appdata/savedgames` and must use letters, digits, underscores and hyphens. Without a save, the harness requests a fresh game. Preflight checks for installation files and conflicting bridge files. It cannot validate game compatibility.

The runner stages the addon and a temporary test configuration. It starts a private server and a game process, reads a live actor, places a synthetic scout three metres away and requires observation in both directions. It checks the movement acknowledgement, requests a probe, captures a screenshot and requests a clean exit. `--no-screenshot` skips image capture. A screenshot command acknowledgement alone cannot pass the screenshot check. The default scenario timeout is 180 seconds plus up to 15 seconds for clean shutdown. On failure the harness terminates only its spawned game process.

Look under `artifacts/game-*/` for the JSON result, new logs and screenshots. These files can include machine-specific details. Keep them local. The harness removes its flag, mailbox files, temporary settings, and its own addon on normal cleanup. If the runner itself is forcibly terminated, check for leftover files before reusing the dedicated install.

`npm test` also runs the scenario against a Lua 5.1 fixture with mocked game APIs, real mailbox files and TCP connections. This covers the bridge when a game is unavailable. It cannot establish compatibility with a particular engine build.
