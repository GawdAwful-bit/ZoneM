# ZoneM

ZoneM uses [RayLink b102 on Anomaly](https://github.com/stormie-labs/RayLink-Coop/releases/tag/b102). Its [dedicated server fork](server/README.md) keeps story mode off and preserves ordinary jobs. Choose **ZoneM Freeplay** (default) for this server, **Stock RayLink** for an ordinary upstream server, or a trusted module set for a customized ZoneM world.

## Join

1. Unzip ZoneM into a writable folder of its own. Run **ZoneM.exe**.
2. Select an existing unpacked RayLink client’s **bin\AnomalyCoopDX11AVX.exe**, or drop an Anomaly 1.5.3 EXE into the window. The installer copies and checks the required stock files into a new **Game** folder, downloads the pinned official b102 ZIP and applies Engine and Core. For offline setup put **anomaly-coop-0.102.0.zip** next to ZoneM.exe first. Existing destinations are never overwritten.
3. Enter a nickname and your host’s address including the RayLink **UDP** port, e.g. `localhost:27960`. Or pick a listing under **Public**. Click **Join server**. Client and server must use compatible builds and modules.

New ZoneM layouts show a connecting screen during direct join. Press **Esc** to cancel. New players still receive the server's character offer. Rebuild the host layout and use the matching export when updating. Stock RayLink keeps its own title menu.

**Save address** keeps a local list in ZoneM.json. RayLink uses the selected game's own appdata and player key. Keep that installation to keep the identity. The launcher does not transfer characters from the retired server or send its account tokens. Selecting someone else's server shares your connection information with its operator.

## Host

Follow the [Freeplay setup guide](server/README.md) for new or existing dedicated worlds. A story-enabled or unverifiable save will be refused without conversion. Forward the chosen UDP port for internet play where necessary. A prior TCP forwarding rule alone will not work. Send the address directly to friends to stay unlisted. An unlisted server can still be reached by someone who knows the address.

To advertise an already-running dedicated instance started with `-coop_dedicated PORT`, run `./Advertise.ps1 -Name "My server"` from PowerShell on the host. This voluntarily publishes the connection's public IPv4, server name and port in the ZoneM browser. Use `-ServerProcessId` when multiple instances are running. Stop the script to stop refreshing. The listing expires within 90 seconds. No router or firewall settings are changed. Listing names are unverified and the directory does not guarantee reachability. The companion does not change any RayLink listing settings.

## Modules

Select a listing marked **Server mods** or paste the host's HTTPS link into **Server mod link**. ZoneM checks the manifest on selection and again before joining. Approve a new set once, then the launcher downloads and verifies missing files automatically. Mods can run code in Anomaly. Only approve publishers you trust.

Choose **community** for [player businesses](modules/packages/zm_business/README.md), [housing](modules/packages/zm_housing/README.md), [PDA Messages chat](modules/packages/zm_pda_chat/README.md) and [first-time character creation](modules/packages/zm_character/README.md). [NPC commission and property taxes](modules/packages/zm_estate/README.md) default to zero. Start with a disposable world. Housing and business checks include a local two-client game session. See the [roadmap](ROADMAP.md) for remaining checks. Freeplay stays unchanged by default.

The [property guide](modules/SITES.md) lists 15 homes and 12 businesses on 14 maps. Repairs come with the home. Press **Use** at a door or **F7** at a counter.

Hosts can use the [published community manifest](https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/main/modules/hosted/community/manifest.json) for the matching b102 community layout. For custom sets use **New set…** and **Export server mods…**. Upload the exported files to static HTTPS hosting and pass the manifest URL with `-Mods` to Advertise.ps1, or share the link privately. The [module guide](modules/README.md) covers audio, graphics, scripts, AI assets, hosting and updates.

## Development

Run `git submodule update --init` to obtain the pinned server scripts before running checks.

Windows, .NET 8 SDK, PowerShell 7 and Node 22+ for directory checks. Run `dotnet run --project launcher/checks`, `./launcher/checks/Advertise.Tests.ps1`, `node --test launcher/directory/worker.test.mjs` and `./launcher/build.ps1`. The capture executable checks the ZoneM handoff without running Anomaly. For a private full install check use `dotnet run --project launcher/checks -- --install SOURCE_EXE NEW_DIRECTORY ZIP_PATH`. Use a dash for ZIP_PATH to download it. The ZIP and game files are never bundled.

See [roadmap](ROADMAP.md) and [contributor rules](AGENTS.md).
