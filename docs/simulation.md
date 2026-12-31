# Host-owned Cordon simulation

This is a development build. The signed 0.5 release still uses client observations for named characters and cannot join a server running this protocol.

## Who owns the world

A separate copy of Monolith on the server PC runs the stock Anomaly population system. It uses its own game directory, options, appdata and save directory. It starts without a player login. Only this process runs the shared AI. The Node server remains headless. The simulation currently requires Windows, DX11 and a desktop session. It still has a native actor, and the game limits which entities are online.

The host exports complete snapshots of online stalkers and mutants with a sequence number and lifetime IDs. The server rejects partial frames, expires stale snapshots after five seconds and selects the nearest 112 bodies within 120 metres of each accepted player position. Joining players do not contribute NPC positions or health. The host continues to simulate distant groups under the normal ALife rules. The current bridge does not replicate offline groups.

Player games suppress the normal initial population and smart terrain respawns. They render local, non-colliding models from the host packets using known stock visuals. Missing or unrecognized models are skipped. The client never creates a local squad from a packet. The harness separately measures visible model transforms and counts actual local AI objects.

## Running an isolated host

Use matching development packages. Install Anomaly and Monolith through the matching launcher first. Exit the game. From the Windows server folder, make a separate worker installation in a new directory.

```powershell
.\node.exe worker.mjs setup "D:\ZoneM\Game" "D:\ZoneM-World"
```

Set `simulationGame=D:\ZoneM-World` in the host's private `server.cfg`. Run the regular setup and start scripts. The server waits up to two minutes for the first complete population snapshot before listening. If Anomaly exits, the server shuts down. Leave the worker window running and stop the server with Ctrl+C. A blank setting disables the simulation and leaves just the player network. Never point the server at a player's active game. Large read-only game archives may be hard-linked on the same drive. Keep game files, accounts and worker data out of source control and releases.

## Repeatable test

Use two disposable installations and a separate disposable worker. The combat test deliberately takes the characters to an existing encounter and can kill actors in that temporary world. Do not run it against a personal game.

```powershell
npm run playtest -- --alpha C:/Test/A --bravo C:/Test/B --server C:/Test/Server --worker C:/Test/World --native --combat
```

Replace `--combat` with `--mutant` to shoot and loot a wild mutant. Native spawns, movement and loot vary between runs. The test can fail if it cannot locate a suitable target or the body has no supported items. To test the packaged server starting and stopping its own simulation with zero players, run `node harness/worker.mjs C:/Test/Server C:/Test/World` separately.

The harness starts its own worker and keeps it alive when restarting the network server. It modifies only its own temporary SQLite character positions to move the players. It does not create targets or move them to a test room. Removing `--combat` runs a non-destructive movement and population check in the disposable game. The `--internet` option uses a local test directory. The reports contain private test credentials.

## Verified locally on Windows

One PC ran two independent DX11 player games and a third DX11 process for Anomaly AI. The [two-player harness](../harness/playtest.mjs) passed 88 checks with Cordon collision data, TLS and a local test directory. Both player games had over 21,000 ALife records and zero local stalkers or mutants when audited. The harness checked both the native registry and bound game objects.

- One ordinary stalker moved 2.75 m on the host. The same two samples measured 2.48 m and 2.75 m in the two rendered games. The check allows 1.5 m for interpolation and sampling delay.
- Both players fired their PMs at the same stalker. They saw the wound, then the corpse after seven rounds. One player received a round of worn 5.56×45 FMJ. The test compared the host receipt with the change in that player's actual inventory.
- Separate runs followed an existing dog and cat through damage, death and loot. The dog yielded meat and the cat yielded a claw. These are examples of the game's loot rolls. No fixed reward is configured.

## Current limits

- Only Cordon is playable. Host restarts start a fresh Anomaly world. The server saves player positions separately.
- The host sends poses, health, visual references and targets. Rendered models have limited animation coverage. Dialogue, trade, quests and replica collisions are still missing.
- The server checks the shot direction from an engine fire callback against approximate body bounds. It optionally checks static Cordon geometry. The host game processes damage. Spread, bullet travel, penetration, equipment and hit zones do not have full fidelity. Player weapon reports are trusted. Anomaly attributes these hits to the simulation actor. Enemies cannot yet independently perceive, target or damage each connected player.
- Use within 2.5 metres requests the first eligible item from the nearest body. The host draws from native corpse inventory or the stock mutant loot roll. Only selected food, attachment and ammunition classes are transferable. Player inventory is local across launches. A disconnect while transferring an item can lose it. Weapon drops, full inventory menus, harvest requirements and exact item metadata need further work. Use disposable sessions.
