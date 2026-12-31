# ZoneM 0.4 Cordon playtest · Windows x64

This build tests two players joining the same headless server, seeing each other and moving around Rookie Village. Use matching 0.4 clients and server. The server owns character positions and a shared supply case. Ordinary NPCs, damage, equipment contents, inventory, quests and Anomaly saves are local. Avoid combat and stay in Cordon.

## Joining with a private invite

1. Download **ZoneM-launcher-win-x64.zip** and extract the whole ZIP into a writable folder. Most 0.2 builds need this manual upgrade. [ZoneM releases](https://github.com/GawdAwful-bit/ZoneM/releases)
2. Run **ZoneM.exe**. Drag the full official Anomaly 1.5.3 `.7z` onto the launcher while it is still compressed. To import an existing Anomaly 1.5.3 installation, drag its `AnomalyLauncher.exe` or `bin/AnomalyDX11.exe` instead. Allow at least 25 GiB free. ZoneM verifies the source and downloads Monolith MT separately. [Installation details](launcher.md#installation)
3. Drag your own `player-*.json` invite onto the launcher or use **Import invite or directory**. The launcher opens **Private**. Use one invite per player and keep it private. It contains a login token and the server certificate.
4. Select your profile in **Private** and choose **Join server**. Wait through the loading screens. The first join starts in Rookie Village. Subsequent joins restore the last accepted Cordon position by default. Check the ZoneM line at the top for nearby players or connection status.
5. Exit Anomaly before joining another session. The launcher stays open to run the connection. Each launch creates a fresh local Anomaly game and uses isolated playtest autosaves. The server remembers your ZoneM character separately.

## Try the shared case

Look down between the two starting positions inside the building in Rookie Village. The HUD shows the case distance and controls.

- Press **J** within 2.5 metres to pick up the case. Try taking it at the same time as the other player. Only one player can own it.
- Stand within three metres of a friend and press **K** to hand it over. The nearest visible player is the recipient.
- Press **J** while carrying it to drop it at your feet. An abandoned case returns to the starting room after about five minutes.
- Walk a few metres and reconnect. Check the saved position and owner. Place the case back in the starting room before exploring.

The case is a ZoneM object. It does not appear in Anomaly's inventory. These controls use the J and K physical keys on a US keyboard.

## Joining through the browser

For an advertised server, select it in **Internet**. Only custom directories need a separate descriptor. Use the **Player** field and **Save** to set your display name. Your player ID stays the same when you rename it. **Favorites** and **History** let you return to servers. If the host gives you an address, use **Direct Connect** and check the first-use certificate fingerprint with the host. [Browser and identity details](launcher.md#server-browser)

After installation, **Update** becomes available when the launcher finds a newer signed full launcher ZIP from a GitHub prerelease. Select **Update** and confirm. The launcher verifies and stages the download, closes so the updater can replace `ZoneM.exe` and the bundled files, then reopens. [Update details](launcher.md#updates)

## Upgrading a 0.3 host

Stop the old server cleanly. Keep the previous folder intact as a rollback copy. Extract the 0.4 server into a new folder. Copy your existing `server.cfg`, account file, TLS files, configured data directory and private `playtest-*` folders into the new server, keeping their relative paths. Copy any custom directory override and password file you use. Start the new server. Preserve the old world before its first 0.4 start. Never run two servers against the same database. Existing personal invites keep working when the game endpoint, certificate and credentials are unchanged.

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

Use Node.js 24, two disposable 0.4 launcher installations with Anomaly already installed, and a separate extracted 0.4 server package. Run from the repository root. The default mode uses private TLS invites over loopback. The harness checks both clients’ movement and recovery after a server restart, then closes both games.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server
```

Add `--internet` to test the **Internet** discovery and player identity path. The harness starts a temporary HTTPS directory on loopback, advertises the game server, verifies that each client discovers it and retains its own player ID, and checks that the listing disappears after shutdown.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --internet
```

Both modes run the launcher backend directly. Test the WPF controls, an actual remote connection and how animations look separately. Keep reports under `artifacts/playtest-*/` private because the harness stores temporary credentials there.
