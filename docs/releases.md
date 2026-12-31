# ZoneM Windows playtests

## [0.6.5 Private playtest](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.5-playtest.1)

Close Anomaly and use **Refresh → Update** in the launcher. Both players and the server need 0.6.5 for all changes. Keep your existing game folder and invite.

- **F8 → Give item** includes **Headlamp** (torch slot, L) and **Flashlight** (detector slot, O with a free hand). Keys are the stock defaults.
- The HUD keeps the targeted revive prompt and hides other players’ numerical health. God mode prevents ongoing damage. Healthy unmasked players with sufficient stamina should no longer pant just from accumulated travel.
- Search a nearby body with the stock use key. Human and mutant bodies share the same loot panel. The client stabilizes the position of a settled corpse.
- The launcher supplies the stock deferred terrain shader for a missing distant pass. Black patches and transparent ground on the affected RTX 4070 still need a repeat visit. [Terrain diagnostic](terrain.md)

The [roadmap](../ROADMAP.md) includes experiments and tests added after this release. They are separate from these downloads.

## [0.6.3 Native owner menu](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.3-playtest.1)

Close Anomaly and use **Refresh → Update**. This includes 0.6.2 movement and playtest controls. [Configure the local helper](owner-ui.md) for in-game F8. The desktop tray remains available for server management.

## [0.6.2 NPC movement and host controls](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.2-playtest.1)

Close Anomaly on each PC, then use **Refresh → Update**. Movement works with 0.6.1 servers. The new owner controls need 0.6.2 on the host and target client. See the [movement measurements](npc-cadence.md) and [host dashboard](admin-overlay.md). The game, mods and invites stay under the launcher folder. The identity defaults to `%LOCALAPPDATA%\ZoneM`. The .NET launcher and update staging also use Windows temporary storage.

## [0.6.1 Windows startup fix](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.1-playtest.1)

With Anomaly closed, choose **Refresh → Update**. Both 0.6 builds use the same protocol. The launcher fixes a cold-start DX11 shader compile failure using a verified local game archive. It keeps existing overrides and removes the temporary shader on exit if unchanged. Newly assigned NPC identities now distinguish workers starting in the same second.

[Windows and Linux CI](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52903954417) passed at 43654e0. Two fresh clients passed 19 startup and rendering checks and removed the shader. Two clients from the signed ZIPs and a patched Cordon worker passed 110 checks with simulated lag and reconnects. They both saw the lethal animation and selected the same ammunition. Only one received it. Both invite holders authenticated locally on a separate migrated host. Disposable copies of 0.3 and 0.6.0 upgraded through the public GitHub feed and retained the test profile, invite and save. The external connection remains unverified.

## [0.6 private co-op playtest](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.6.0-playtest.1)

Use the same 0.6 client and server. The protocol changed. Back up the entire old server before migration. Extract the new server to a separate folder and use copies of its configuration, accounts, TLS keys and data. Check that absolute paths point into the new copy. Never share a worker directory or live world database between two hosts. An unchanged address, certificate and account keep the private invite valid.

The dedicated package starts with AI off. For host-owned characters and mutants, follow the [simulation setup](simulation.md) and provision game files separately for each enabled level. Select `npcCombat=true` for native attacks against players. Use `persistSimulation=true` to checkpoint native worlds. Shut down with Ctrl+C and wait for the worker to finish. A server without a game worker can still run movement and connection tests.

Installed 0.3 through 0.5 launchers can check for the signed update with **Refresh** and **Update**. Early 0.2 installations need a new launcher extraction. Keep the matching client and server folders for rollback. Restore a pre-upgrade copy of the database if reverting. The server keeps supported character and loot state, while progression and some inventory still lack coverage. Use disposable characters for this test.

See the [paired test](playtest.md), [worker verification](worker-mode.md#travel-on-the-patched-workers), [update rehearsal](update-rehearsal.md) and [known gameplay limits](simulation.md#current-limits). The experimental native binaries used for local rendering tests are separate from the downloadable packages.

The [Windows and Linux checks](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52901584089) passed at c0076a0. Both Windows ZIPs were extracted into disposable test folders. Two DX11 clients and a patched Cordon worker passed 113 checks with delay and connection interruptions. Both players saw a stalker die and selected the same item. One received two 12×76 slugs and the server recorded a single acknowledgment. Both private invites also authenticated on a separate loopback migration. The older 0.3 launcher updated from the published GitHub feed, reopened and preserved the test save, invite and profile. A second run using the stock engine and a temporary local browser directory passed 85 checks. Both games saw the same boar flinch and return to a walk. The forwarded internet path still requires a separate PC.

## 0.5 release and rollback guide

Use the [Windows x64 playtest release](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.5.0-playtest.1) for both participants and the host. Only the clients need game files.

| Starting point | Action for a 0.5 server |
| --- | --- |
| New client or original 0.2 launcher | Extract the 0.5 launcher into a new writable folder. Follow the [game import steps](launcher.md#installation). |
| 0.3 or 0.4 launcher with game installed | Close the game. Select **Refresh** and **Update**, confirm the restart and check for **v0.5.0**. |
| 0.5 client | Use Anomaly 1.5.3, Monolith MT 2026.12.26 and the bundled scripts. The first join can take several minutes for content verification. |
| New host | Follow [private provisioning](dedicated.md#set-up-a-private-playtest). Keep optional modules off for the baseline test. |
| 0.2 to 0.4 host | Upgrade in a separate directory with the old configuration and private data. Keep an offline copy of the original installation. |
| Mixed game builds | Upgrade both sides before playing. The Cordon build identifier changed for 0.5. |

## Upgrade and rollback

Before upgrading, exit both the game and launcher. Preserve the old launcher directory including its game and private invites. Make an [encrypted profile backup](profile.md) separately. Stop the server with Ctrl+C and wait for shutdown. Save its entire folder and any data configured outside it. Protect the account file, TLS key, password, invites and world snapshots.

Follow the [server migration steps](playtest.md#upgrading-an-older-host). Check absolute paths in the copied configuration before starting the new server. Point them at copies so the original database remains untouched. Confirm the endpoint, certificate, invite and listing mode. Join with two distinct invites, move a few metres, transfer a 9×18 FMJ box and restart. Check character positions. Native inventory and health reset on a fresh launch.

To roll back a release, stop the new server and clients, retain their folders for diagnosis and restart the preserved, matching older server and clients. Use the pre-upgrade database with the older server. Progress made since the upgrade stays in the newer copy. For a world-only rollback within 0.5, use the [snapshot and safety backup procedure](backups.md). A world snapshot excludes launcher profiles and host credentials.

## Build and verify

Use a clean checkout of tag `v0.5.0-playtest.1` on Windows x64 with the [launcher prerequisites](launcher.md#build-and-inspect). Supply the license matching your Node.js 24 distribution.

```powershell
npm ci --ignore-scripts
npm test
./launcher/build.ps1 -NodeLicense C:/build/node/LICENSE -DirectoryDescriptor master/official.json
./dedicated/build.ps1 -NodeLicense C:/build/node/LICENSE
```

Extract fresh copies of the ZIPs from `artifacts/` for the [unattended two-client run](playtest.md#unattended-developer-check). Keep signing keys and test installations outside the source tree. Local builds do not carry the official release signature. To exercise the current signed update from a disposable 0.4 package, run `node harness/update.mjs path/to/older-launcher.zip --github`. This follows the live update feed, which may advance past 0.5.

## Two-client results

Both runs used fresh extractions of the signed release packages on one Windows PC. Each used two independent Anomaly DX11 games. The private run passed 56 checks. The browser run passed 60, including discovery through a temporary local directory, static Cordon geometry and removal of the listing on shutdown.

| Native readback | Private invites | Browser |
| --- | --- | --- |
| FMJ reserves before transfer | 32 / 32 | 32 / 32 |
| FMJ reserves after transfer | 16 / 48 | 16 / 48 |
| Revived actor health | 35% | 35% |
| Fanatic health after controlled change | 90% / 90% | 90% / 90% |
| Distance between the two games’ positions for Wolf at that sample | 0.13 m | 0.98 m |

The shot was fired by the engine. The downing step called the game's before-death handler directly. The NPC check changed one existing NPC's health on one client and sampled both. Real lethal hits, synchronized death and sustained combat remain unverified.

The 0.5 checks covered two local DX11 clients, a private loopback host and a separate run with a local browser directory. A second machine behind another internet connection still needs to verify a real forwarded port and play through the [two-player checklist](playtest.md#first-two-player-check).
