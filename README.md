# ZoneM

ZoneM uses [RayLink b102 on Anomaly](https://github.com/stormie-labs/RayLink-Coop/releases/tag/b102). Its [dedicated server fork](server/README.md) keeps story mode off and preserves ordinary jobs. The launcher prepares each server’s required mods automatically.

## Join

1. Unzip ZoneM into a writable folder on a local NTFS drive. Open **ZoneM.exe**.
2. Drop the **Anomaly 1.5.3 ZIP** onto the setup screen. A folder inside the ZIP is fine. If you have a **.7z** archive, extract it first and drop the game folder or AnomalyLauncher.exe. ZoneM verifies the required game files, downloads the official RayLink b102 patch and builds a separate **Game** folder. It refuses to overwrite an existing installation.
3. Enter a nickname, select a **Public** or **Saved** server and click **Join server**. Review the source and files the first time you join a modded server or when its pack changes. ZoneM fetches missing files, verifies them and starts the client. An incomplete pack blocks launch.

For a private server, open **Direct connect**, paste the host’s ZoneM invite and click **Save address**. A plain host and UDP port such as `localhost:27960` selects Freeplay. Tick **Stock RayLink** only for ordinary upstream servers. For an existing unmodified b102 game, go to **Settings** and select its **bin\AnomalyCoopDX11AVX.exe**. For an offline patch, put **anomaly-coop-0.102.0.zip** next to ZoneM.exe before setup.

For a new ZoneM profile the launcher seeds `g_always_active on` so the client can keep receiving the first character offer if it loses focus. This keeps the game active in the background. Existing preferences and ordinary Stock RayLink launches are left alone.

For ZoneM servers the launcher hides during play. Press **Esc** to cancel a direct connection, select **Leave** at character creation, or confirm **Return to ZoneM** from the pause menu. When the game closes, the launcher reopens with the same server selected. Connection errors remain visible for diagnosis. The client keeps the shared menu files for character creation, pause controls and confirmation dialogs. Stock RayLink keeps its normal menus.

**Save address** keeps a local list in ZoneM.json. RayLink uses the selected game's own appdata and player key. Keep that installation to keep the identity. The launcher does not transfer characters from the retired server or send its account tokens. Selecting someone else's server shares your connection information with its operator.

## Host

Follow the [Freeplay setup guide](server/README.md) for new or existing dedicated worlds. A story-enabled or unverifiable save will be refused without conversion. Forward the chosen UDP port for internet play where necessary. A prior TCP forwarding rule alone will not work. Send the address directly to friends to stay unlisted. An unlisted server can still be reached by someone who knows the address.

To advertise an already-running dedicated instance started with `-coop_dedicated PORT`, run `./Advertise.ps1 -Name "My server"` from PowerShell on the host. This voluntarily publishes the connection's public IPv4, server name and port in the ZoneM browser. Use `-ServerProcessId` when multiple instances are running. Stop the script to stop refreshing. The listing expires within 90 seconds. No router or firewall settings are changed. Listing names are unverified and the directory does not guarantee reachability. The companion does not change any RayLink listing settings.

## Modules

Hosts select a preset in **Settings → Hosting tools**. Public listings carry the HTTPS manifest through **-Mods**. For private servers, send a single invite like `zonem://play.example.org:27960?mods=https://mods.example.org/community/manifest.json`. A bare address cannot tell the launcher which mods an unlisted server needs. Mods can run code in Anomaly. Only approve publishers you trust.

Hosts can choose **community** for [player businesses](modules/packages/zm_business/README.md), [housing](modules/packages/zm_housing/README.md), [PDA Messages chat](modules/packages/zm_pda_chat/README.md) and [first-time character creation](modules/packages/zm_character/README.md). [NPC commission and property taxes](modules/packages/zm_estate/README.md) default to zero. Start with a disposable world. Housing and business checks include a local two-client game session. See the [roadmap](ROADMAP.md) for remaining checks. Freeplay stays unchanged by default.

The [property guide](modules/SITES.md) lists 15 homes and 12 businesses on 14 maps. Repairs come with the home. Press **Use** at a door or **F7** at a counter.

Hosts can use the [published community manifest](https://raw.githubusercontent.com/GawdAwful-bit/ZoneM/main/modules/hosted/community/manifest.json) for the matching b102 community layout. For custom sets use **New set…** and **Export mods…**. Upload the exported files to static HTTPS hosting and pass the manifest URL with `-Mods` to Advertise.ps1, or share the link privately. The [module guide](modules/README.md) covers audio, graphics, scripts, AI assets, hosting and updates.

## Development

Run `git submodule update --init` to obtain the pinned server scripts before running checks.

Windows, .NET 8 SDK, PowerShell 7 and Node 22+ for directory checks. Run `dotnet run --project launcher/checks`, `./launcher/checks/Advertise.Tests.ps1`, `node --test launcher/directory/worker.test.mjs` and `./launcher/build.ps1`. The capture executable checks the ZoneM handoff without running Anomaly. For a private full install check use `dotnet run --project launcher/checks -- --install ANOMALY_SOURCE NEW_DIRECTORY ZIP_PATH`. Use a dash for ZIP_PATH to download it. The ZIP and game files are never bundled.

Run `dotnet run --project launcher/checks -c Release` before the PowerShell harness. `./launcher/checks/New-StockZip.ps1 -Game PATH -OutFile ARCHIVE.zip` creates a private nested ZIP fixture. `./launcher/checks/ZipJoin.Tests.ps1 -Archive ARCHIVE.zip` tests the WPF drop and install in a new local folder. Add `-LivePort PORT -BackgroundClient` only for an authorized, running loopback server with the matching community manifest. The background option uses a disposable windowed profile so an unfocused unattended game can update. The harness closes its own client and retains the disposable folder for inspection.

Run `node server/checks/zm_return.mjs` for offline menu checks. With an authorized community server already running on loopback, `pwsh -STA -File launcher/checks/Return.Tests.ps1 -Game PATH -Port PORT` uses a disposable client, chooses **Leave** at the character offer, checks for a clean exit and removes the test folder. Use a clean b102 client for PATH.

See [roadmap](ROADMAP.md) and [contributor rules](AGENTS.md).
