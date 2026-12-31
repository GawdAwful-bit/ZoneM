# ZoneM server directory

The Windows prerelease includes [the official descriptor](../master/official.json). Open **Internet** to browse the [live list](https://zonem-directory.zonem-services.workers.dev/v1/servers). An empty array means no servers are advertising. The directory only handles discovery. Clients connect directly to game hosts, so public hosts publish their game IP. Private games never register. Browsing still contacts Cloudflare, and the launcher queries listed hosts for status.

## Hosted service

[worker.mjs](../master/worker.mjs) uses one SQLite-backed Durable Object and the connecting IPv4 reported by Cloudflare. TLS uses the public certificate for the workers.dev hostname. Signed advertisements expire after 60 seconds. Unused challenges expire after 15 seconds. The Worker caps daily successful listing changes at 28,000. A continuously advertised game uses about 4,320 renewals and 8,640 requests per day at the current 20-second interval. Budget for roughly six continuous listings before additional churn, subject to [Workers](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) quotas. Player counts do not consume one heartbeat per player.

To verify the Worker locally with Node 24, run the following from the project root. The harness uses the local runtime and a simulated peer address. It creates no public listings.

```powershell
npm install --no-save wrangler@4.177.0 miniflare@5.20261217.1
npx wrangler deploy --dry-run --config master/wrangler.jsonc --outdir .local/worker-build
node harness/directory.mjs --expiry
```

To deploy your own instance, configure a workers.dev subdomain, sign in with `npx wrangler login` and run `npx wrangler deploy --config master/wrangler.jsonc`. Replace the descriptor host with your deployment hostname. Build both packages with `-DirectoryDescriptor master/official.json`. Keep all deployment credentials out of the packages.

## Standalone master

The ZoneM master is an HTTPS directory for game servers that opt in. It starts empty and holds listings in memory. Stopping the master clears the directory. Advertising publishes the server's address, port, TLS certificate and the listing fields below. Player tokens, game passwords and private keys stay with the game server.

### Windows setup

1. Extract the whole `ZoneM-master-win-x64.zip` into a writable folder under your Windows account. Open PowerShell in that folder.
2. Set up the directory using your own public IPv4 address in place of `PUBLIC_IPV4`. The optional port defaults to `25371`.

   ```powershell
   .\node.exe .\master.mjs setup PUBLIC_IPV4 25371
   ```

3. Double-click `start.bat`. The master listens on `0.0.0.0` at the configured TCP port. Configure access to that port separately if clients connect from outside your network.
4. Share `ZoneM-directory.json` with game operators and players who should use this directory. `ZoneM-local.json` connects from the master PC through `127.0.0.1`. Use `127.0.0.1` at setup only for local testing.

Both descriptor files contain `{type, v, host, port, caPem}`. They trust this directory's TLS certificate for their respective IP addresses. Keep `master-data` private. Setup refuses to overwrite an existing configuration or descriptor. Press Ctrl+C to stop the master.

To allow remote connections through Windows Firewall, optionally double-click `allow-port.bat` and choose **1**. The helper reads the same `server.cfg` port as the master. It displays the rule for this folder's `node.exe` and the active network profiles, then requests Windows administrator approval after you type `yes`. Choose **2** to remove that rule. Forwarding through a router is configured separately.

## Game server integration

Import `directory`, `advertise`, `unlist` and `listServers` from `master/directory.mjs`. The module uses built-in Node APIs only.

- `directory(obj)` validates a parsed descriptor and returns `{type: 'zonem-directory', v: 1, host, port, caPem}`.
- `await advertise(descriptor, listing, keyPem)` publishes or refreshes one listing. Call it only after opt-in and refresh every 15–20 seconds. Each successful heartbeat lasts up to 60 seconds.
- `await unlist(descriptor, listing, keyPem)` removes the matching endpoint immediately. If the master is unavailable, the listing expires on its own.
- `await listServers(descriptor)` returns an array of fresh listings. Each object has the submitted fields and the master's observed `host`. The client bounds response sizes and gives each operation a five-second network deadline.

The listing fields are `name`, `port`, `caPem`, `description`, `region`, `tags`, `mods`, `build`, `map`, `online`, `maxPlayers` and `password`. `tags` and `mods` are strings. `password` is a boolean flag. `caPem` is the game TLS certificate as a single PEM block. The matching private key is passed locally as `keyPem` to sign a single-use challenge that covers the action and listing fields.

The master takes the game host from the immediate HTTPS peer. It rejects private and special-use IPv4 addresses for listing and ignores forwarded headers. A loopback peer uses the operator-configured public IPv4 instead. Configuring `127.0.0.1` explicitly permits loopback listing tests. The game certificate must contain the resulting address as an IP SAN. A different certificate cannot replace or remove a live listing at the same host and port. To rotate a game certificate, unlist with the old key or wait for expiry before listing with the new one. The master performs no reachability probes. Outbound connections from a game server should therefore exit through the public IP that players use to reach it. [IANA IPv4 special-purpose address registry](https://www.iana.org/assignments/iana-ipv4-special-registry)

The master allows up to 256 concurrent listings, 16 per advertised IPv4, and 120 HTTPS requests per minute per peer. A heartbeat and an unlist each use two requests for the challenge and signed action.

## Build and test

Use Windows x64 with Node.js 24 and the full Node distribution license. Run from the repository root.

```powershell
./master/build.ps1 -NodeLicense .local/node-license.txt
node --test test/master.test.mjs
```

The build writes `artifacts/ZoneM-master-win-x64.zip` with a fresh copy of the master and its runtime. It excludes descriptors, private keys and runtime state.

For an isolated test, `startMaster({ host: '127.0.0.1', port: 0, publicHost: '127.0.0.1', cert, key })` starts on an ephemeral TCP port and returns `{port, close()}`. `close()` returns a promise.
