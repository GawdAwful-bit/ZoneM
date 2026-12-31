# Duplicate login with two native games

Run this on Windows with two separate disposable launcher installs containing compatible Anomaly builds, plus the matching dedicated server package.

```powershell
node harness/duplicate.mjs --alpha "E:\Fixtures\Alpha" --bravo "E:\Fixtures\Bravo" --server "E:\Fixtures\ServerPackage"
```

Each launcher must have its own physical `Game` directory. Start with no `Game/appdata/zonem` or `Game/appdata/zonem_saves` directory. The harness provisions a loopback-only TLS server in a temporary directory and creates two independent Ed25519 profiles there. It checks the staged certificate fingerprint and launches both games through their packaged controllers.

Once both games are authenticated and receiving updates, Bravo's bridge disconnects while its Anomaly process stays alive. The packaged bridge has no identity-switch API, so one short-lived packaged TLS session uses Bravo's native pose and Alpha's signing profile. The server must answer `ALREADY_ONLINE`. The harness then reattaches Bravo's profile through its stock bridge to the same native game and verifies that Bravo recovers the same world and character IDs, Alpha never rejoins, and both actors appear in each other's snapshots again. Neither game restarts during the probe.

The harness shuts down the two fixture games and server, removes its mailboxes and temporary profiles, and deletes the staged server and credentials. The packaged launcher restores its temporary boot configuration. Unexpected native saves are preserved. Successful output includes `PASS ALREADY_ONLINE`.

`node --test test/duplicate.test.mjs` exercises the same authenticated sequence with real signed TLS connections and stock bridges fed by two independent actor mailboxes. Run the command above to verify native process and game behavior.
