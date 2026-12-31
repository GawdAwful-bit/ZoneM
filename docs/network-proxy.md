# Simulated network conditions for local game tests

Use the optional TCP relay in the automated harness to exercise latency, limited bandwidth and reconnect without leaving the test machine. It forwards raw TCP bytes and preserves TLS between the test client and the local server. The client continues to verify the server's certificate.

## API

```js
import { startNetworkProxy } from './harness/network-proxy.mjs';

const proxy = await startNetworkProxy({
  targetPort: gameServer.port,
  latencyMs: 75,
  bytesPerSecond: 64 * 1024,
});

try {
  // Keep the existing TLS trust configuration. Point the client at this port.
  const clientConfig = { ...localClientConfig, host: proxy.host, port: proxy.port };
  await startAndWaitForClient(clientConfig);
  await proxy.disconnectFor(300);
  await waitForClientReconnect();
} finally {
  await proxy.close();
}
```

Start the local target before starting the relay. Use the returned `host` and `port` for the test client or its loopback directory entry. Preserve the target's certificate, trust settings and credentials. Issue the target certificate for the address the client will use. An IPv4 loopback certificate does not cover an IPv6 loopback address.

| Option | Default | Accepted values |
| --- | --- | --- |
| `targetHost` | `127.0.0.1` | `127.0.0.1`, `::1`, or `localhost` |
| `targetPort` | Required | Integer 1–65535 |
| `listenHost` | `127.0.0.1` | `127.0.0.1`, `::1`, or `localhost` |
| `listenPort` | `0` | Integer 0–65535. Zero chooses a free port |
| `latencyMs` | `0` | Integer 0–5000, added independently in each direction |
| `bytesPerSecond` | `0` | Integer 0–100,000,000 per connection and direction. Zero removes the cap |
| `maxConnections` | `8` | Integer 1–32 active connections |

The literal `localhost` maps directly to `127.0.0.1` without DNS. Use `::1` explicitly for IPv6. There is no upstream discovery and no wildcard listener.

`disconnectFor(ms)` immediately drops active connections at both ends and rejects new connections on the same port during the outage. It accepts an integer from 1 to 30,000 ms. It resolves to `true` when connections can resume, or `false` if the proxy closes first. Only one outage may be active. The client owns its retry policy and establishes a new TLS connection when it reconnects.

`close()` closes the listener, destroys both sides of every connection, cancels delays and waits for shutdown. It can be called more than once.

## Timing model

The relay queues bytes in order with bounded buffering and observes socket backpressure. It applies the configured latency to incoming data and paces each write to the configured bandwidth. There is no random jitter. OS timer scheduling and socket buffering can add delay or lower the observed throughput. Set test deadlines with room for TLS handshake traffic and scheduler variation. A stream half-close is delivered after the queued bytes in that direction.

Run `node --test test/network-proxy.test.mjs` to exercise the relay with local fixtures. The module has no effect on game tests that do not use it.
