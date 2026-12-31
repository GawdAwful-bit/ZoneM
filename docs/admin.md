# Local dedicated server administration

Set `localAdmin=true` in `server.cfg` and start the dedicated server. Run the default administration CLI on the server host from the OS account that owns the server folder. In a packaged folder, use the bundled Node runtime.

```powershell
.\node.exe .\admin.mjs status
.\node.exe .\admin.mjs ban guest-1
.\node.exe .\admin.mjs unban guest-1
.\node.exe .\admin.mjs restart
.\node.exe .\admin.mjs stop
```

To target another server folder, put `--directory PATH` before the command. Each server folder supports one running admin controller. No admin command is available through the game listener or the public directory.

## Permissions

The server authorizes local administration through access to its `.admin` directory. On Windows, use a private server folder on a local NTFS volume. Protect the folder against modification or replacement by untrusted accounts. The `.admin` directory inherits the folder's NTFS access control list. Node's file mode does not set or verify Windows ACLs. Keep this folder out of public file shares and web roots.

On POSIX the server and owner CLI require both the server folder and `.admin` to belong to their account. Other users cannot have write access to the server folder or any access to `.admin`. Run the server under an account with access to its own data and worker directories.

### Optional delegated roles

The owner can delegate moderation or status to separate local OS accounts. The existing CLI uses the owner channel unless `--role` selects a delegated channel. Provision the directories and their OS permissions before starting the server. The server discovers them on startup and leaves a role disabled when its directories are absent.

| Role | Commands | Filesystem access |
| --- | --- | --- |
| `owner` | `status`, `ban`, `unban`, `stop`, `restart`, `god`, `noclip`, `give` | Private `.admin` directory |
| `moderator` | `status`, `ban`, `unban` | Read `.admin-roles/moderator` output. Write requests inside `.admin-roles/moderator/inbox`. |
| `observer` | `status` | Read `.admin-roles/observer` output. There is no request inbox. |

```powershell
.\node.exe .\admin.mjs --role observer status
.\node.exe .\admin.mjs --role moderator ban guest-1
```

Keep `.admin-roles` and both role output directories under server-account control. Give each delegated account traversal through the ancestors to its role directory, plus read access to that role's generated files. Give moderators write and delete rights on entries **inside their inbox**. Keep write, rename, and delete access to the server tree, the role directories themselves, and all other control paths with the server account and its trusted OS administrators. Windows deployments need an inheritable ACL on the inbox that preserves server-account read and delete access to requests and an inheritable read ACL on the output directory for the appropriate role. [Windows file security and access rights](https://learn.microsoft.com/en-us/windows/win32/fileio/file-security-and-access-rights)

On POSIX, a typical layout uses mode `0711` on `.admin-roles`, group-specific mode `0750` on each role directory, and mode `2770` on the moderator inbox. Own all three directories and the inbox with the server account. Put moderators and the server account in the inbox's group so the server can read the group-readable requests. Use a separate group for observers. The server checks ownership and unsafe write permissions on channel directories. Windows deployments depend on ACLs applied by the operator. [Node.js file modes](https://nodejs.org/download/release/v24.19.0/docs/api/fs.html#file-modes)

The server derives authority from the request's inbox. A role switch in the CLI selects a path and grants no filesystem rights. A moderator can change entries in the configured shared ban list, including bans added by the owner. To revoke a role's access, stop the server, remove that account's OS access, then start again. Requests from the old epoch expire.

## Bans and restarts

The `ban` and `unban` commands update the configured `bannedFile`. Player IDs are case-sensitive. The file retains existing comment lines, other entries, its UTF-8 byte-order mark if present, and its line endings. An already applied change succeeds as `unchanged`. A disabled, unrecognized, or protected ban path is left alone. The dedicated server's live ban reload applies the updated list, including to active sessions. Use either the CLI or direct replacement of the ban file for a given edit, and avoid running both at once. [Dedicated server settings](dedicated.md)

`stop` and `restart` use the dedicated server's normal shutdown callback. A lifecycle reply of `accepted` means the callback was dispatched. Use `status` to check when the replacement is `ready`, or the audit log to verify completion or failure. Existing players reconnect once the new server is ready. World database, worker saves, and backups are managed by the server's existing shutdown and backup paths. [Backup and restore](backups.md)

## Owner playtest controls

Use the player's case-sensitive ID. `god` and `noclip` require `on` or `off`. `give` requires an item section from the server's `admin-items.json` catalog and a decimal count from 1 to 10. The section token accepts 1 to 64 lowercase ASCII letters, digits, and underscores.

```powershell
.\node.exe .\admin.mjs god guest-1 on
.\node.exe .\admin.mjs noclip guest-1 off
.\node.exe .\admin.mjs give guest-1 medkit 2
```

A `completed` receipt with code `queued` confirms that the server accepted the request for delivery. Check the player's result for confirmation from the game. An unavailable or declining handler returns a `failed` receipt and the CLI exits with code 1. Check the result before retrying a grant.

When the server supplies a player report callback, `.admin/players.json` updates once a second. It contains `updatedAt` in Unix milliseconds and a `players` list with `id`, `name`, `god`, `noclip`, `supported`, and `result` for each player. `supported` indicates whether the player can receive playtest controls, and `result` describes the latest action. A graceful stop removes the report. After a crash, use `status` and the report timestamp to check freshness.

### Reference behavior

- Vanilla PvP binds `g_god` and `g_no_clip` to local actor flags behind build gates. The deathmatch purchase handler resolves the sending client and actor for match inventory changes. ZoneM uses three fixed owner actions and leaves player eligibility and item validation to the server. [Console registrations](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/console_commands.cpp#L1976-L1984), [deathmatch server event handler](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_deathmatch_process_event.cpp#L6-L27)
- xrRazom gates the same flags in its console and sends typed item-spawn facts from the host to peers. The pinned Monolith release registers `g_god` with `-dbg` and gates `g_no_clip` to debug builds. ZoneM lets the game confirm whether it could apply a typed request and reports that result separately from queue acceptance. [xrRazom console gates](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/console_commands.cpp#L2992-L3011), [xrRazom item replication](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/sync/xrr_item_facts_host.cpp#L276-L294), [Monolith console gates](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/console_commands.cpp#L2926-L2945)

## Audit and command limits

`.admin/audit.ndjson` records the UTC time, action, request ID, outcome, player ID for targeted actions, and the validated arguments for playtest actions. Invalid requests produce rate-limited rejection entries without copying their contents. The log preserves accepted requests and the outcomes of completed actions across restarts. Once the audit reaches its 16 MiB limit, the server rejects new changes. Move the log to a private archive while the admin controller is stopped to resume with a fresh log.

Moderation writes `.admin/moderation.ndjson`, with a separate 16 MiB limit so it cannot fill the owner audit. The server records the moderation channel and does not attempt to identify an individual OS user from a request file. Only the owner has access to the audit files. Moderators receive their own command results in their role directory.

Each command inbox accepts one pending request. The server processes one action at a time and checks the owner inbox first. Requests expire after 30 seconds and apply only to the server instance that accepted them. After a timeout, check the audit before retrying. If `status` shows `offline`, start the server normally. Gameplay metrics remain in `health.json` when operator reporting is enabled. [Dedicated health reports](dedicated.md#monitor-server-health-and-audit-events)

### Windows setup and concurrent replies

The port helper accepts the documented npcTargetLimit setting alongside the other server options. If a new reply replaces the receipts file while a command is polling it, the controller opens and validates the latest file again. It never resends the command. Unsafe files remain an error. See the concurrent replacement test in test/admin.test.mjs.

The original PvP and Monolith NET_Server.cpp read portsv= when connecting. xrRazom uses XrrNetManager for host transport. None provides a local Windows firewall configuration parser or file-based admin receipt queue for ZoneM.
