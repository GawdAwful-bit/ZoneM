# ZoneM roadmap

ZoneM connects players to ordinary RayLink servers. A host can install RayLink independently. RayLink handles gameplay, identity and persistence. There is no separate ZoneM simulation or server protocol.

## 1. Retire the custom server

- [x] Archive the previous implementation and pending experiments locally on `archive/pre-raylink`. The last published pre-transition commit is `8e45965`.
- [x] Remove the old server, native patches, client bridge, custom accounts, gameplay tests and obsolete release jobs from main.

## 2. Launcher

- [x] Select an existing stock RayLink client or prepare one from Anomaly 1.5.3 and the official RayLink Engine and Core.
- [x] Save server addresses and a nickname locally, then pass the chosen endpoint directly to the stock client. Leave the player's RayLink key in place.
- [x] [Capture the launcher handoff](launcher/checks/Program.cs) and verify through a private install that the DX11 AVX executable matches b102, without importing keys or saves. No game server was started.
- [x] Deploy a separate [RayLink listing directory](launcher/directory/worker.mjs). [Advertise](launcher/Advertise.ps1) an existing dedicated process by opt-in companion, with no changes to RayLink. Five offline directory tests passed and live GET returned HTTP 200. No public server was registered in testing.
- [x] [Build the portable Windows package](launcher/build.ps1). The WPF Join button started a capture executable in the expected directory with the stock flags. Both the offline ZIP and automatic GitHub download produced a matching b102 client on a local installation. No live server join or in-game test was performed for this change.

## 3. Modding framework

- [x] Define [local sets and packages](modules/README.md) with exact versions and deterministic dependency resolution.
- [x] [Build separate client and server layouts](launcher/ui/Modules.cs) and pass the client layout through RayLink's native filesystem flag. Stock mode skips the module layer. The generated server command leaves world management to the operator.
- [x] Ship a disabled [log-only example](modules/packages/zonem_example/gamedata/scripts/zonem_example.script). The [launcher checks](launcher/checks/Program.cs) cover mismatched dependencies, cycles, conflicts, modified layouts and stock fallback. Built the example layout over the real installed files. Script execution inside RayLink was outside this check.

## 4. Distribution and server-specific work

- [ ] Restore launcher updates from compatible ZoneM release packages.
- [ ] Use native administration interfaces where needed. Add housing, businesses and PDA missions as separate opt-in modules after the framework is usable.
