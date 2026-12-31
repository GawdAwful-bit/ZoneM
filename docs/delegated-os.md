# Delegated OS account regression

The Linux harness runs ZoneM's production `startAdmin` file controller and `admin.mjs` CLI against an isolated fixture. The owner process runs as the CI runner user. The moderator and observer run as different, existing non-root UIDs. The fixture creates no operating-system accounts and starts no game, listener, or network service.

## Linux CI step

The test workflow includes this step after checkout and Node 24 setup. Use an ephemeral Linux runner with `setfacl` already installed, existing `nobody` and `daemon` accounts, and an authorized noninteractive identity switch. The step uses `sudo` only to run Node as one of those unprivileged accounts. No Node process runs as root. The harness applies ACLs only to directories it just created under `/tmp`. The source checkout, any running server, and existing permissions are outside the fixture.

```yaml
- name: Test distinct delegated OS accounts
  if: runner.os == 'Linux'
  shell: bash
  timeout-minutes: 3
  run: |
    set -euo pipefail
    command -v setfacl >/dev/null
    node_bin="$(command -v node)"
    fixture="$("$node_bin" harness/delegated-os.mjs prepare "$(id -u nobody)" "$(id -u daemon)")"
    program="$fixture/delegated-os.mjs"
    owner_pid=
    cleanup() {
      if [[ -n "$owner_pid" ]]; then
        kill -TERM "$owner_pid" 2>/dev/null || true
        wait "$owner_pid" || true
      fi
      "$node_bin" "$program" cleanup "$fixture"
    }
    trap cleanup EXIT

    "$node_bin" "$program" owner "$fixture" &
    owner_pid=$!
    "$node_bin" "$program" wait-ready "$fixture"
    sudo -n -u nobody -- "$node_bin" "$program" moderator "$fixture"
    "$node_bin" "$program" verify "$fixture" banned
    sudo -n -u daemon -- "$node_bin" "$program" observer "$fixture"
    sudo -n -u nobody -- "$node_bin" "$program" unban "$fixture"
    "$node_bin" "$program" verify "$fixture" restored

    kill -TERM "$owner_pid"
    owner_status=0
    wait "$owner_pid" || owner_status=$?
    owner_pid=
    test "$owner_status" -eq 0
```

## What the run proves

- Both delegates read their own stock CLI status. Each receives `EPERM` from the kernel for a signal-zero check of the fixture owner PID, and the CLI still reports the owner as ready. Each is denied access to the owner's settings, ban file, private control files and the other role's endpoint. The observer cannot read moderator receipts or write in the moderator inbox. The moderator can read its receipts and cannot overwrite them.
- The moderator submits a `ban` and an `unban` through the production CLI. Owner-side checks verify the actual ban-file bytes after each command, both correlated receipts, the separate moderation audit, and the protected configuration. The moderator can use its own inbox. The server rejects an ordinary owner-only `stop` request submitted through that inbox, even when it bypasses the CLI argument check. The controller remains ready throughout.
- Role directories remain owner-controlled. The moderator inbox inherits a named read ACL for the server owner. The CLI's `0640` request mode supplies that ACL's read mask, allowing the server to read the moderator-owned file. The observer never gets an inbox. The test grants no rights to a real operator directory.

The cross-UID stage verifies POSIX DAC and ACL behavior for the file controller. It does not cover Windows NTFS ACLs, credential provisioning, live game ban enforcement, or production system service management. A green same-UID Node test is insufficient to mark the delegated OS accounts milestone complete. Record the Linux CI run before checking it off.

## Reference decisions

Read both pinned snapshots with `git show` and `git grep HEAD` before changing or testing this path, then compare against Monolith and current ZoneM. The source guide is [Multiplayer references](references.md).

- **Vanilla PvP `39c7348`.** `xrGame/xrServer.cpp` handles `M_REMOTE_CONTROL_AUTH`, keeps authority in the authenticated client state, clears it on logoff, and gates delayed `M_REMOTE_CONTROL_CMD` before console execution. `game_cl_mp.cpp::OnRadminMessage` displays replies to the requesting client. Keep the authorization check and requester-specific result principles. ZoneM's local roles use filesystem channels and typed commands. The match admin password, console dispatch and client admin flag do not provide a delegated OS account test.
- **xrRazom `8fe4b7a`.** `xrr_net_rpc.cpp::check_peer_save_load_allowed` checks host policy and cooldown before dispatching typed peer quicksave/load requests and sends refusals only to the requester. `xrr_net_manager.cpp::unregister_peer` cleans authenticated peer state on disconnect. The inspected xrRazom host, peer and RPC paths expose no local moderator/observer OS ACL equivalent. Keep the narrow typed actions and separate rejection results at the host boundary. Use the real OS for the additional ZoneM file permissions.
- **Monolith `5bfd2f8` and ZoneM.** `src/xrGame/xrServer.cpp` retains the remote console authentication and dispatch path. ZoneM `dedicated/server.mjs::run` instead supplies callbacks to `dedicated/admin.mjs::startAdmin` only when `localAdmin` is enabled. `roleChannel`, `acceptedRequest`, and `adminCommand` are the relevant checks. The harness calls those real controls without starting the dedicated game listener. It reuses no reference source or binaries.

## Local evidence

```powershell
node --test --test-name-pattern='delegated|ACL plan|owner evidence|CLI refuses preparation|moderation audit' test/delegated-os.test.mjs test/admin.test.mjs
```

On Windows, seven targeted tests passed and the existing POSIX-only directory test was skipped. This verifies the UID guard, ACL layout plan, evidence checker, and existing channel policy. The [Linux job](https://github.com/GawdAwful-bit/ZoneM/actions/runs/52941980881) subsequently passed the cross-UID step with separate owner, moderator and observer identities. Windows ACL enforcement remains outside the scope of that run.
