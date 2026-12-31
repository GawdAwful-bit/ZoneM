# Set up a shared Cordon worker

Use a separate, private ZoneM dedicated server folder on Windows and an
installed ZoneM launcher `Game` folder. Close the launcher game and stop the
dedicated server before setup. Choose the `Game` folder itself. Setup checks
for the Anomaly DX11 executable, the Monolith game archive and the launcher
layout with local appdata and saves.

Double-click `setup.bat`, answer the server and invite prompts, and paste the
path at **Installed ZoneM Game folder**. Answer **yes** at the next prompt to
enable experimental shared NPC combat. The default answer is **no**, which
still runs the shared native population. Press Enter at the Game prompt to
keep an existing simulation configuration or to create a **network-only**
server when no worker is configured. Network-only setup does not provide
shared native AI.

For unattended setup, pass `--game` and add `--npc-combat` only if you want
experimental shared NPC combat. The example stays on loopback and uses a
disposable copy of an installed Game as its source.

```powershell
.\node.exe .\provision.mjs --name 'Cordon worker test' --host 127.0.0.1 --bind 127.0.0.1 --players 'host,guest' --port 25371 --game 'C:\Test\ZoneM\Game' --npc-combat
```

Omitting `--game` keeps the existing automation behavior. A new setup stays
network-only and a previously configured worker is left as configured.

Setup copies the private Cordon worker into `playtest-*/cordon` alongside
the generated invite folder. It sets `simulationGame` to that worker and
enables `persistSimulation`. The provisioner skips launcher appdata and
ZoneM client scripts. Large stock database archives may be hard-linked where
supported, so treat the installed stock archives as immutable. Keep the
generated folder private. It contains the TLS key and account tokens as well
as the worker. If setup replaced an existing loopback configuration, it
preserves the original file as `playtest-*/server.cfg.previous`. A server
already configured with TLS or a remote bind requires a fresh extraction
for this setup flow.

The stand-alone `worker.mjs` provisioning command remains available to
operators who configure workers manually.

## Run a local integration check

1. Use a fresh server extraction, a disposable Game source and an unused
   loopback port. Run the command above with the path to that source. Check
   the shared-simulation mode in the setup output and confirm that
   `server.cfg` points inside the new `playtest-*` folder.
2. Run `start.bat`. Wait for `Anomaly ready in l01_escape` and the dedicated
   server listening message. Join with the generated `invites/local` files
   from separate launcher sessions if testing shared play. Use the combat
   selection if testing native enemy interactions.
3. Stop the server gracefully with Ctrl+C. In the private worker, verify
   `appdata/zonem_saves/zonem-l01_escape.json` and its referenced native save.
   Start the same dedicated folder again to verify it can load that save.
