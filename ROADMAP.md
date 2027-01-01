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
- [ ] Build the portable Windows package.

## 3. Modding framework

- [ ] Define a minimal opt-in module format, dependency handling and reproducible selection.
- [ ] Install modules into an isolated setup with stock mode as the default. Refuse conflicts and offer a clean way back.
- [ ] Document a minimal example and test ZoneM's module lifecycle only.

## 4. Distribution and server-specific work

- [ ] Restore launcher updates from compatible ZoneM release packages.
- [ ] Use native administration interfaces where needed. Add housing, businesses and PDA missions as separate opt-in modules after the framework is usable.
