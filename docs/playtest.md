# Private Cordon playtest · Windows x64

This build tests two players joining the same headless server, seeing each other and moving around Rookie Village. Each game still simulates its own world. NPCs, damage, equipment, inventory, quests and saves are local. Avoid combat and stay in Cordon. Use one invite per player. Keep the server private.

## Joining a friend

1. Download **ZoneM-launcher-win-x64.zip** from the [playtest release](https://github.com/GawdAwful-bit/ZoneM/releases/tag/v0.2.0-playtest.1). Extract the whole ZIP into a new writable folder. Allow 35 GiB free. These development builds are unsigned.
2. Run **ZoneM.exe**. Select **Install**. If the automatic download fails, use [ModDB's official full Anomaly 1.5.3 archive](https://www.moddb.com/mods/stalker-anomaly/downloads/stalker-anomaly-153). Drag the unopened `.7z` onto the launcher. It verifies the archive and downloads Monolith MT separately. Extraction can take several minutes.
3. Drag your personal `player-*.json` invite onto the launcher. Only use files received privately from the host. The invite contains a login token and the server certificate.
4. Select the online profile and choose **Join server**. Wait through the loading screens. A fresh character starts in Rookie Village. Check the ZoneM line at the top for a nearby player or connection status.
5. Exit Anomaly before joining another session. The launcher stays open to run the connection. Every join starts a new character and uses separate playtest autosaves.

## Hosting

Extract **ZoneM-server-win-x64.zip** to a different folder. Follow [private setup](dedicated.md) to create the accounts and TLS invites. Use only TCP 25370 if keeping the default port. The router must forward that port to the server PC. Windows Firewall must allow the server executable on that port. The optional `allow-port.bat` helper lets you review and approve a scoped rule or undo it.

Start `start.bat` and leave the console open. On the same PC, use your own invite from the `invites/local/` subfolder. Give each friend only their corresponding file from `invites/`. Never share the server folder. Stop with Ctrl+C. Remove the forwarding and firewall rule when finished if you do not plan to keep hosting.

## First two-player check

- Confirm the host and remote client each see a standing player about two metres away. Take turns rotating, walking, sprinting and stopping. Check that the other player's direction and motion look correct.
- Walk out of the room into the village together. Look for sliding feet, hovering, clipping, sudden position corrections or disappearing models. Remote models are visual and do not block passage.
- Have one player quit. The other should see the model disappear. Rejoin with the same invite. Check that exactly one model returns.
- If the host sees the server but the friend sees **Offline**, check the remote invite, TCP forwarding, Windows rule and whether the public address has changed. A local test cannot verify inbound internet reachability. A carrier-grade NAT or second router may prevent forwarding.
- Report the build, both players' observed behavior and the last successful step. Remove tokens, addresses and personal information from any logs or screenshots before sharing. Never attach an invite.

## Unattended developer check

Use two disposable installations and a separate extracted server package. The command runs the launcher backend directly, creates isolated credentials on loopback, checks movement, removes the server mid-session, restarts it, checks recovery and closes both games.

```powershell
npm run playtest -- --alpha E:/Test/A --bravo E:/Test/B --server E:/Test/Server
```

The v0.2.0 Windows package check passed all 29 steps on one PC. Two real DX11 clients joined with distinct TLS profiles, spawned facing each other, requested walk, run and idle cycles, and reconnected after the server restarted. The two server instances accepted 218 moves combined with zero rejections. Each client produced a screenshot and exited cleanly. The harness reads animation selections and transforms, so it cannot independently judge whether a movement looks natural.

Reports under `artifacts/playtest-*/` are private. The test creates a temporary server and credentials there. The interactive desktop, real internet path and human assessment of animation quality remain separate checks.
