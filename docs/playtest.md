# ZoneM 0.5 Cordon playtest · Windows x64

Use matching 0.5 clients and server for a two-player test in Rookie Village. Anomaly populates Cordon through its normal simulation. ZoneM shares movement, time, weather, player health, PM pistol shots and dropped 9×18 FMJ ammunition. Nearby named NPCs such as Wolf and Fanatic share movement corrections and nonlethal damage. Random squads, mutants, NPC deaths, most inventory, camps, stashes and quests still run separately on each PC. Use disposable characters and stay in Cordon.

## Joining with a private invite

1. Download **ZoneM-launcher-win-x64.zip** and extract the whole ZIP into a writable folder. Most 0.2 builds need this manual upgrade. [ZoneM releases](https://github.com/GawdAwful-bit/ZoneM/releases)
2. Run **ZoneM.exe**. Drag the full official Anomaly 1.5.3 `.7z` onto the launcher while it is still compressed. To import an existing Anomaly 1.5.3 installation, drag its `AnomalyLauncher.exe` or `bin/AnomalyDX11.exe` instead. Allow at least 25 GiB free. ZoneM verifies the source and downloads Monolith MT separately. [Installation details](launcher.md#installation)
3. Drag your own `player-*.json` invite onto the launcher or use **Import invite or directory**. The launcher opens **Private**. Use one invite per player and keep it private. It contains a login token and the server certificate.
4. Select your profile in **Private** and choose **Join server**. Wait through the loading screens. The first join starts in Rookie Village. Subsequent joins restore the last accepted Cordon position by default. Check the ZoneM line at the top for nearby players or connection status.
5. Exit Anomaly before joining another session. The launcher stays open to run the connection. Each launch creates a fresh local Anomaly game and uses isolated playtest autosaves. The server remembers your ZoneM character separately.

## Playing together

- Start close to each other. Look for Wolf and Fanatic in the village. The server chooses one game to report each recognized NPC's movement. The other game keeps its own AI, so paths and combat decisions can still differ.
- Use your PM normally. Your teammate receives the gunshot event. Remote player models are visual only. There is no shared PvP hit detection.
- In the downloadable **0.5** build, stand within 2.5 metres and press **Z** to revive. Development builds instead use the named first aid interaction below.
- On **main**, aim at the downed player's torso within 2.5 metres. Check their name in the lower-center prompt. Press the displayed **Use** key and confirm the first aid offer. Anomaly takes one use of a standard, army or scientific medkit. A player without a kit sees a missing-kit prompt. A downed player can still press **Z** after 20 seconds for self-recovery.
- Drop a box of standard **9×18 FMJ** from your backpack onto level ground nearby. Wait for it to settle. Your friend can pick it up using Anomaly's usual interaction. Other items and storage remain local.
- The server saves positions. Health, NPC state and ammo transfers are session-only. Avoid disconnecting during a transfer. Each new game starts with a PDA and PM.

## Joining through the browser

For an advertised server, select it in **Internet**. Only custom directories need a separate descriptor. Use the **Player** field and **Save** to set your display name. Your player ID stays the same when you rename it. **Favorites** and **History** let you return to servers. If the host gives you an address, use **Direct Connect** and check the first-use certificate fingerprint with the host. [Browser and identity details](launcher.md#server-browser)

After installation, **Update** becomes available when the launcher finds a newer signed full launcher ZIP from a GitHub prerelease. Select **Update** and confirm. The launcher verifies and stages the download, closes so the updater can replace `ZoneM.exe` and the bundled files, then reopens. [Update details](launcher.md#updates)

## Upgrading an older host

Stop the old server cleanly. Keep the previous folder intact as a rollback copy. Extract the 0.5 server into a new folder. Copy your existing `server.cfg`, account file, TLS files, configured data directory and private `playtest-*` folders into the new server, keeping their relative paths. Copy any custom directory override and password file you use. Start the new server. Preserve the old world before its first 0.5 start. Never run two servers against the same database. Existing personal invites keep working when the game endpoint, certificate and credentials are unchanged.

## Hosting

Extract **ZoneM-server-win-x64.zip** to a different folder. For a private test, create accounts and TLS invites using the private setup. If you use router forwarding, configure the game server’s TCP port, which defaults to 25370. The optional `allow-port.bat` helper lets you review and approve a scoped Windows Firewall rule or undo it. [Private server setup](dedicated.md)

Run `start.bat` and leave the console open. On the server PC, use your own invite from the `invites/local/` subfolder. Send each friend their own file from `invites/`. Keep the server folder private. Stop with Ctrl+C. Remove the forwarding and firewall rule when finished if you do not plan to keep hosting.

## First two-player check

- Confirm the host and remote client each see a standing player about two metres away. Take turns rotating, walking, sprinting and stopping. Check that the other player's direction and motion look correct.
- Walk out of the room into the village together. Look for sliding feet, hovering, clipping, sudden position corrections or disappearing models. Remote models are visual and do not block passage.
- Have one player quit. The other should see the model disappear. Rejoin with the same invite. Check that exactly one model returns.
- If the host sees the server but the friend sees **Offline**, check the remote invite, TCP forwarding, Windows rule and whether the public address has changed. A local test cannot verify inbound internet reachability. A carrier-grade NAT or second router may prevent forwarding.
- Report the build, both players' observed behavior and the last successful step. Remove tokens, addresses and personal information from any logs or screenshots before sharing. Never attach an invite.

## Unattended developer check

Use Node.js 24, two disposable 0.5 launcher installations with Anomaly already installed, and a separate extracted 0.5 server package. Run from the repository root. The default mode uses private TLS invites over loopback. The harness checks both clients’ movement and recovery after a server restart, then closes both games.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --native
```

With `--native`, the harness fires a real pistol, triggers the before-death callback, revives the second actor and transfers a box through the engine pickup callback. It compares NPC positions, adjusts Fanatic’s health in one disposable game and reads both health values back. Never use this option on a personal save.

Add `--internet` to test the **Internet** discovery and player identity path. The harness starts a temporary HTTPS directory on loopback, advertises the game server, verifies that each client discovers it and retains its own player ID, and checks that the listing disappears after shutdown.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --native --internet
```

Both modes run the launcher backend directly. Test the WPF controls, an actual remote connection and how animations look separately. Keep reports under `artifacts/playtest-*/` private because the harness stores temporary credentials there.
