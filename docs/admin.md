# Local dedicated server administration

Run the administration CLI on the server host from the same OS account that owns the server folder. The server must have local administration enabled. In a packaged folder, use the bundled Node runtime.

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

On POSIX the server and CLI require both the server folder and `.admin` to belong to their account. Other users cannot have write access to the server folder or any access to `.admin`. Run the server under an account with access to its own data and worker directories. Share any read-only status reports separately from the control directory.

## Bans and restarts

The `ban` and `unban` commands update the configured `bannedFile`. Player IDs are case-sensitive. The file retains existing comment lines, other entries, its UTF-8 byte-order mark if present, and its line endings. An already applied change succeeds as `unchanged`. A disabled, unrecognized, or protected ban path is left alone. The dedicated server's live ban reload applies the updated list, including to active sessions. Use either the CLI or direct replacement of the ban file for a given edit, and avoid running both at once. [Dedicated server settings](dedicated.md)

`stop` and `restart` use the dedicated server's normal shutdown callback. A lifecycle reply of `accepted` means the callback was dispatched. Use `status` to check when the replacement is `ready`, or the audit log to verify completion or failure. Existing players reconnect once the new server is ready. World database, worker saves, and backups are managed by the server's existing shutdown and backup paths. [Backup and restore](backups.md)

## Audit and command limits

`.admin/audit.ndjson` records the UTC time, action, request ID, outcome, and player ID for ban changes. Invalid requests produce rate-limited rejection entries without copying their contents. The log preserves accepted requests and the outcomes of completed actions across restarts. Once the audit reaches its 16 MiB limit, the server rejects new changes. Move the log to a private archive while the admin controller is stopped to resume with a fresh log.

The control directory accepts one pending request and runs one action at a time. Requests expire after 30 seconds and apply only to the server instance that accepted them. After a timeout, check the audit before retrying. If `status` shows `offline`, start the server normally. Gameplay metrics remain in `health.json` when operator reporting is enabled. [Dedicated health reports](dedicated.md#monitor-server-health-and-audit-events)
