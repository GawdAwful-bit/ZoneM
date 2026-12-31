# ZoneM 0.4 release and rollback guide

Use the [Windows x64 playtest release](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.4.0-playtest.1) for both participants and the host. Only the clients need game files.

| Starting point | Action for a 0.4 server |
| --- | --- |
| New client or original 0.2 launcher | Extract the 0.4 launcher into a new writable folder. Follow the [game import steps](launcher.md#installation). |
| 0.3 launcher with game installed | Close the game. Select **Refresh** and **Update**, confirm the restart and check for **v0.4.0**. |
| 0.4 client | Use Anomaly 1.5.3, Monolith MT 2026.12.26 and the bundled scripts. The first join can take several minutes for content verification. |
| New host | Follow [private provisioning](dedicated.md#set-up-a-private-playtest). Keep optional modules off for the baseline test. |
| 0.2 or 0.3 host | Upgrade in a separate directory with the old configuration and private data. Keep an offline copy of the original installation. |
| Mixed game builds | Upgrade both sides before playing. The Cordon build identifier changed for 0.4. |

## Upgrade and rollback

Before upgrading, exit both the game and launcher. Preserve the old launcher directory including its game and private invites. Make an [encrypted profile backup](profile.md) separately. Stop the server with Ctrl+C and wait for shutdown. Save its entire folder and any data configured outside it. Protect the account file, TLS key, password, invites and world snapshots.

Follow the [server migration steps](playtest.md#upgrading-a-03-host). Check absolute paths in the copied configuration before starting the new server. Point them at copies so the original database remains untouched. Confirm the endpoint, certificate, invite and listing mode. Join with two distinct invites, move a few metres, transfer the case, stop the server cleanly and restart. Check character positions and ownership promptly because abandoned cases return after five minutes.

To roll back a release, stop the new server and clients, retain their folders for diagnosis and restart the preserved, matching older server and clients. Use the pre-upgrade database with the older server. Progress made since the upgrade stays in the newer copy. For a world-only rollback within 0.4, use the [snapshot and safety backup procedure](backups.md). A world snapshot excludes launcher profiles and host credentials.

## Build and verify

Use a clean checkout of tag `v0.4.0-playtest.1` on Windows x64 with the [launcher prerequisites](launcher.md#build-and-inspect). Supply the license matching your Node.js 24 distribution.

```powershell
npm ci --ignore-scripts
npm test
./launcher/build.ps1 -NodeLicense C:/build/node/LICENSE -DirectoryDescriptor master/official.json
./dedicated/build.ps1 -NodeLicense C:/build/node/LICENSE
```

Extract fresh copies of the ZIPs from `artifacts/` for the [unattended two-client run](playtest.md#unattended-developer-check). Keep signing keys and test installations outside the source tree. Local builds do not carry the official release signature. To exercise the current signed update from a disposable 0.3 package, run `node harness/update.mjs path/to/older-launcher.zip --github`. This follows the live update feed, which may advance past 0.4.

The 0.4 checks covered two local DX11 clients, a private loopback host and a separate run with a local browser directory. A second machine behind another internet connection still needs to verify a real forwarded port and play through the [two-player checklist](playtest.md#first-two-player-check).
