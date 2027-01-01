# ZoneM

A Windows launcher and optional modules for [RayLink on Anomaly](https://github.com/stormie-labs/RayLink-Coop/releases/tag/b102). ZoneM connects directly to a stock RayLink dedicated server. The old ZoneM server, accounts, private JSON invites and TCP ports are retired.

## Join

1. Unzip ZoneM into a writable folder of its own. Run **ZoneM.exe**.
2. Select an existing unpacked RayLink client’s **bin\AnomalyCoopDX11AVX.exe**, or drop an Anomaly 1.5.3 EXE into the window. The installer copies and checks the required stock files into a new **Game** folder, downloads the pinned official b102 ZIP and applies Engine and Core. For offline setup put **anomaly-coop-0.102.0.zip** next to ZoneM.exe first. Existing destinations are never overwritten.
3. Enter a nickname and your host’s address including the RayLink **UDP** port, e.g. `localhost:27960`. Or pick a listing under **Public**. Click **Join server**. Client and server must use compatible builds and modules.

**Save address** keeps a local list in ZoneM.json. RayLink uses the selected game's own appdata and player key. Keep that installation to keep the identity. The launcher does not transfer characters from the retired server or send its account tokens. Selecting someone else's server shares your connection information with its operator.

## Host

Use RayLink's normal dedicated setup. No ZoneM server software is required. Forward the chosen UDP port for internet play where necessary. A prior TCP forwarding rule alone will not work. Send the address directly to friends to stay unlisted. An unlisted server can still be reached by someone who knows the address.

To advertise an already-running dedicated instance started with `-coop_dedicated PORT`, run `./Advertise.ps1 -Name "My server"` from PowerShell on the host. This voluntarily publishes the connection's public IPv4, server name and port in the ZoneM browser. Use `-ServerProcessId` when multiple instances are running. Stop the script to stop refreshing. The listing expires within 90 seconds. No router or firewall settings are changed. Listing names are unverified and the directory does not guarantee reachability. The companion does not change any RayLink listing settings.

## Modules

The launcher opens in stock mode. The [module guide](modules/README.md) covers local packages, dependencies, the optional log-only example, preparing an existing server's layout and returning to stock. Enable only reviewed sets.

## Development

Windows, .NET 8 SDK, PowerShell 7 and Node 22+ for directory checks. Run `dotnet run --project launcher/checks`, `./launcher/checks/Advertise.Tests.ps1`, `node --test launcher/directory/worker.test.mjs` and `./launcher/build.ps1`. The capture executable checks the ZoneM handoff without running Anomaly. For a private full install check use `dotnet run --project launcher/checks -- --install SOURCE_EXE NEW_DIRECTORY ZIP_PATH`. Use a dash for ZIP_PATH to download it. The ZIP and game files are never bundled.

See [roadmap](ROADMAP.md) and [contributor rules](AGENTS.md).
