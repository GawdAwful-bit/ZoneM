# ZoneM 0.6 private playtest on Windows x64

Use matching 0.6 builds for both players and the server. Start in Cordon near Rookie Village and use the same personal invites you already have for this server. See [earlier releases and playtest results](releases.md).

## Joining with a private invite

1. Extract the full **ZoneM-launcher-win-x64.zip** into a writable folder and run **ZoneM.exe**. If you already use launcher 0.3 or later with Anomaly installed, use **Refresh**, select **Update**, and confirm when the signed 0.6 release is offered. The updater verifies the full ZIP, replaces `ZoneM.exe` and its bundled files, then reopens the launcher. For 0.2 or when the update is unavailable, extract the full ZIP into a new folder. [Update details](launcher.md#updates)
2. If the launcher needs a game installation, drop the full compressed Anomaly 1.5.3 `.7z` or drop `AnomalyLauncher.exe` or `bin/AnomalyDX11.exe` from an existing 1.5.3 installation. Allow at least 25 GiB free. The launcher verifies the source and downloads the pinned Monolith MT files. [Installation details](launcher.md#installation)
3. Open **Private** and select your saved invite. To add it on a fresh launcher, drop your own `player-*.json` onto the window or use **Import invite or directory**. Give each player a distinct invite and keep the files private.
4. Select **Join server** and wait through the loading screens. The first join normally starts near Rookie Village. Keep the launcher open while playing and exit Anomaly before joining again.

## Playing together

- Each join starts a fresh local Anomaly session. With server persistence enabled, the same invite restores your accepted map and position, health, downed state, supported PM ammunition and wear, confirmed loot and medkit doses. Use the same server and invite when testing a reconnect. [Server persistence](dedicated.md#persistent-play)
- Start in Cordon. Travel to Garbage when the host has enabled it. Agroprom, Darkscape and additional [verified surface maps](catalogue.md#running-extra-maps) require host setup. Use stock crossings between enabled maps and confirm the destination with your teammate.
- **First aid.** Stand within 2.5 metres of the downed player and aim at their torso. Check their name in the prompt, press your bound **Use** key and confirm. Successful aid spends one approved use of a standard, army or scientific medkit. If you see the missing-kit prompt, the downed player can press **Z** after 20 seconds to recover.
- **Stock loot.** With a worker running, approach within 2.5 metres of a shared corpse and press your bound **Use** key. Move your aim off any other Anomaly interaction target. Take eligible stock food, attachments, ammunition or medkits from a stalker. Supported mutant parts require the appropriate knife. Guns and quest items stay out of the shared loot list. When both players claim the same item, only one should receive it. [Loot coverage](loot.md#inspecting-an-existing-body)
- To test a player transfer, drop a box of standard **9×18 FMJ** from the backpack on level ground. Let it settle, then have your teammate pick it up normally.

## Joining through the browser

Use **Private** for the two-player invite test. For a separate browser test, select an advertised server in **Internet** or use **Direct Connect** if the host enabled profile joins. Compare the first-use certificate fingerprint with the host. Set your display name in **Player** and select **Save**. Renaming keeps your player ID. [Browser and identity details](launcher.md#server-browser)

## Upgrading an older host

1. Stop the old server with Ctrl+C and keep the entire folder as a rollback copy. Extract the 0.6 **ZoneM-server-win-x64.zip** into a new folder.
2. Copy `server.cfg`, the account file, TLS files, configured world data, and private `playtest-*` folders. Include any worker directories and their committed saves, plus custom directory, password and ban files where configured. Keep relative paths intact. Update absolute paths to point to the copied data.
3. Keep the game address, port, TLS certificate and account tokens unchanged to reuse existing invites. Start only the new server against the copied world. Verify both players can rejoin with their original invites before retiring the old installation. [Server backup and restore](backups.md)

## Hosting

1. Extract the full **ZoneM-server-win-x64.zip** to a writable folder separate from the launcher. For a new private server, run `setup.bat` and enter a server name, a reachable address, two player IDs and a TCP port. Use a LAN or VPN address on that network. For router forwarding, use the public address and forward the chosen TCP port, which defaults to `25370`. Keep `public=false` and `allowProfiles=false` for invite-only access. [Private server setup](dedicated.md#set-up-a-private-playtest)
2. To opt into shared native population, close Anomaly and provide the installed launcher `Game` folder at setup. The private worker is configured by `simulationGame`. Keep `persistSimulation=true` to save its world and `persistCharacters=true` to save players. Answer **yes** to experimental shared NPC combat only if testing it. This sets `npcCombat=true`. Leave the Game prompt blank for a new network-only server or to keep an existing worker. [Worker setup](setup-worker.md)
3. For travel, provision a separate `garbageGame` worker and set `portalDir` to verified stock route data. Add further maps only after the Cordon and Garbage pair works. Give each enabled map its own private worker folder. [Map setup](catalogue.md#running-extra-maps)
4. Run `start.bat` and leave the console open. On the server PC, use your personal invite from `playtest-*/invites/local/`. Give the remote player only their own file from `playtest-*/invites/`. For a remote TCP test, `allow-port.bat` can add a scoped Windows Firewall rule after review. Stop with Ctrl+C and remove any temporary firewall rule or router forwarding when finished.

## First two-player check

- Join with both invites and meet about two metres apart. Take turns turning, walking, sprinting and stopping. Watch for sliding, hovering, clipping or disappearing models.
- Have one player quit and rejoin with the same invite. Check that their model disappears and returns once, and that their saved position and recorded progress return. Repeat after a clean server stop and restart.
- If a worker is enabled, compare one eligible corpse pickup in both sessions. If a player goes down and the other has an approved kit, check that the aid prompt names the right player and one dose is spent. If both Cordon and Garbage are enabled, try one crossing and return together.
- If the remote player sees **Offline**, check the invite, TCP forwarding, the Windows Firewall rule and the public address. A loopback join verifies only the local path. Carrier-grade NAT or a second router can block inbound forwarding.
- Report the build, what each player saw and the last successful step. Remove tokens, addresses and personal information from logs and screenshots. Keep invite files private.

## Unattended developer check

Use Node.js 24, two separate disposable 0.6 launcher installations with Anomaly installed, and a separately extracted matching server package. Run from the repository root. The default harness uses private TLS invites over loopback. `--native` adds native PM, first aid and ammunition transfer checks using disposable fixture data.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --native
```

Add `--internet` to exercise directory discovery and persistent player identities through a temporary loopback HTTPS directory. The harness runs the launcher backend. Test the WPF controls, remote connectivity and how animations look in the manual check. Keep `artifacts/playtest-*/` private because it contains temporary credentials.

### Background paired tests

Use `--background` with `harness/playtest.mjs --native` on Windows for private, disposable client installations. Supply a server package containing WorkerWindow.exe. This mode never applies to the normal launcher. The helper checks that the new process and helper have the same parent, verifies the full image path and process lifetime, and only hides the matching Anomaly window. It polls every 200 ms, so a window can appear briefly. Both games still need graphics hardware.

CoP PvP, xrRazom and pinned Monolith handle window activation in xrEngine/device.cpp, CRenderDevice::OnWM_Activate. The latter two can remain active on focus loss. None manages both local clients' windows from a paired harness. ZoneM reuses the worker window monitor and treats a helper failure while playing as a test error. Use normal visible launches for manual inspection.
