# Abrupt dedicated controller trial

The trial runs the real ZoneM dedicated controller as a disposable Node child. It uses loopback, generated accounts and a fresh SQLite world under `.local/temp98`. TLS is the default and uses a disposable certificate. A TCP option exercises the same authenticated playtest protocol over loopback. No native simulation or game is required.

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/mixed-crash.mjs --live --transport tls --players 32
```

The runner sends synthetic movement and ping traffic from 2 to 32 authenticated peers. It waits for every character and pose to appear in a read-only SQLite checkpoint, then sends and verifies one more move per peer. It checks that those later positions are still absent from SQLite and forcibly terminates only its own Node child without calling dedicated shutdown. The trial fails if that boundary is ambiguous. All old sockets must report disconnect before a new dedicated child binds the same loopback endpoint and opens the same private world.

Reconnecting clients offer positions that differ from the checkpoint. The new server must restore the exact world, character IDs and committed poses and deliver a full cohort view with fresh movement acknowledgements. Movement sequence 1 must then succeed on every new socket. The old session handles must reject further sends.

The final check starts a separate fresh world on the same port with the same test accounts and, in TLS mode, the same certificate. The harness verifies the authenticated welcome, sees the mismatch with its pinned world, closes the socket and discards the welcome before any movement or session state is exposed. World pinning is a client-side guard in this harness. The dedicated server writes the initial join checkpoint before sending its welcome, so the isolated wrong world can contain the test account's initial row. The original SQLite world is verified again after this probe.

The command prints a JSON report with both controller PIDs, the forced exit, closed session count, recovery latency, the checkpoint, later uncheckpointed positions and restored identities. Recovery latency ends when every synthetic client has the expected view at sequence zero. The runner closes clients and reaps all Node children it created before removing its private directory and test credentials.

## Mixed runner API

```js
const report = await runMixedCrash({
  disposable: true,
  transport: 'tls',
  players: 32,
  signal,
  async onPhase(phase, detail, { signal }) {
    // Record evidence or pause at a controlled boundary.
  },
});
```

Import `runMixedCrash` from `harness/mixed-crash.mjs`. Awaited phases are `checkpointed`, `crashed`, `recovered` and `wrong-world-refused`. The checkpoint phase is the safe place to wait for an external mixed runner. If it holds long enough that the next periodic save could overlap the dirty-tail check, the trial commits a new move before forcing the exit. The `crashed` phase includes that final selected checkpoint. Aborting the signal releases a held phase and starts cleanup. The API takes no external host, PID, credentials or world directory.

## Reference comparison and evidence

- CoP `xrServer_CL_disconnect.cpp::OnCL_Disconnected` queues a player-disconnect event and migrates or destroys owned match entities. `xrServer_CL_connect.cpp::OnCL_Connected` adds the new client to the current match. Pinned Monolith retains this lifecycle. The forced process exit bypasses the entire old match lifecycle, so this test requires a new authenticated session and checks persisted state independently. [Pinned references](references.md)
- xrRazom `xrr_net_manager.cpp` releases the outgoing proxy and its leases while keeping peer data for the world. `xrr_peer_proxy.cpp::restore_peer_session_state` rebuilds session state and sends fresh replication. `xrr_peer_db.cpp::XrrPeerDb::save` stores peer data alongside the native save. ZoneM's dedicated controller uses separate socket-local sequence state and the SQLite `openWorld().checkpoint` rows for its persistent identity and pose. [Pinned references](references.md)
- `src/server.mjs` checkpoints live characters periodically, on ordinary disconnect and on clean shutdown. The trial verifies that the periodic checkpoint is already committed while old sockets are still open. It uses the existing transport and replication decoder for the cold reconnect and verifies the post-exit database independently.

Run `node --test test/mixed-crash.test.mjs`. All three focused tests passed. They cover the real TLS crash and cold reconnect, rejection of a different world at the same endpoint, opt-in validation and cancellation while an external caller holds the checkpoint phase. The two-peer TCP smoke passed. In the standalone 32-peer TLS run, all 32 old sockets disconnected and all 32 characters returned to their committed poses. The cohort recovered in 189 ms from the forced exit request, and all sessions accepted movement sequence 1. Native worker persistence, client game recovery, receipts and multi-hour endurance still need separate verification.

Before follow-ups, recheck the references under [AGENTS.md](../AGENTS.md). Keep native assets, evidence and credentials outside Git.
