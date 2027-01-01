# Offline mixed crowd health analysis

Run the analyzer against the anonymized output from a completed private playtest. It reads only the files supplied on the command line and writes a bounded JSON report to stdout. It does not open a listener or attach to a running client.

```powershell
$env:TEMP = $env:TMP = 'E:\ZoneM\.local\temp98'
$trial = 'artifacts/playtest-1798720967399'
node harness/mixed-crowd-health.mjs "$trial/mixed-soak.ndjson" --native "$trial/mixed-native.ndjson" --compact-report "$trial/report.json"
```

The analyzer accepts the existing 8–32 tiers and the exact 48-connection tier. At 48, each observer can have 46 synthetic contacts and the other observer in view. The report uses observer and bot aliases. It lists counts and the longest findings per category. Defaults are `--freeze-ms 2000`, `--max-gap-ms 1800`, `--fresh-ms 1500`, `--post-ms 5000` and `--limit 12`.

## What the existing logs show

- The mixed trace identifies the start and completion of each churn, travel, relay drop and server restart. Findings carry a during-event, post-event or steady context. An overlap describes the measured interval and does not identify a cause.
- Bot move and scene maxima are cumulative server acknowledgement and scene-response high-water marks. The analyzer records large increases seen between reports. A held move-ack counter is scored when the same admitted bot stays put in the counter while another advances. A missed sample, reconnect or map change ends the comparison. A counter hold is separate from a frozen attachment.
- Fresh observer samples can establish a roster-count drop. The `visibleCohortPeers` field in the 48 tier can sometimes prove that the other observer did or did not contribute an expected and visible row. The analyzer marks ambiguous intersections and older records without this field. The totals cannot name a missing bot or prove that a previously moving attachment kept moving.
- `--compact-report` reads the existing compact watcher session counters for the two observers. These describe NPC scene decoding for the whole run, with no event timestamps or player-pose trace. `--native` reuses the process sampler summary. Its clock has no shared mixed-phase anchor in these archives, so CPU and memory figures are run context and remain unaligned to contact findings.

## Contact-level evidence for a future run

The mixed soak captures contacts when its caller supplies `contactOutput`. Use a new file beside the existing mixed trace. Add `--mixed-contacts` to a private mixed playtest to create `mixed-contacts.ndjson` alongside the mixed trace. Pass that file with `--contacts` to the analyzer. The flag defaults to off. The paired runner supplies the following option to `runMixedSoak`.

```js
contactOutput: values['mixed-contacts'] ? join(report, 'mixed-contacts.ndjson') : undefined,
```

The existing state and actor callbacks already populate the needed data. The tracker stamps the first soak poll that sees a new state tick, token-checked crowd sequence or paired actor and transform sequence. Re-reading a sequence keeps its original timestamp. On a welcome, server epoch or observer level change, the tracker waits for new observations before recording the new scope. An unavailable matched transform leaves its age and motion unknown while state and crowd evidence can still be recorded. The sampler includes absent contacts explicitly and emits only plan IDs, timing and evidence flags.

Sidecar rows use the same elapsed timestamp as their aggregate `sample` line. The default interval is the existing one-second mixed sample interval. Shorter churn transitions can occur between samples. The sidecar opens exclusively and stops at 64 MiB on a complete sample batch. At the cap, the soak continues and reports `contactSidecar.capped` and partial contact coverage. Final cleanup is excluded from contact capture. The contact report gives separate fresh state/crowd and transform counts for each observer.

```powershell
node harness/mixed-crowd-health.mjs "$trial/mixed-soak.ndjson" --contacts "$trial/mixed-contacts.ndjson"
```

For aligned fresh frames, the analyzer names network departures, visible attachment losses while the network contact persists, and stale roots left after a contact leaves the view. It records the sampled delay from an observed network contact to a later visible attachment. That interval does not measure one-way network latency. A render hold requires fresh transforms with less than 5 mm of sampled rendered displacement while the target changed by at least 2 cm. A sampled target hold with advancing bot acknowledgements is a separate finding. An idle human does not count as frozen merely for standing still. Comparisons reset on a welcome, server epoch change, level change, stale observation or report gap. Coverage is reported separately for both observers. None of these samples measures display presentation or what happened between observations.

## Evidence and references

The completed archived 32-connection run `playtest-1798720967399` produced 125 analyzed mixed reports, six churns, one relay drop and one restart. Its archived native stream supplied 43 process frames and its compact report supplied both observers' session counters. The longer 32-connection run `playtest-1798805522028` produced 7,401 analyzed reports, 459 churns, ten zone legs, one drop, one restart and 2,490 native process frames. Neither archive has per-contact transforms or the 48-tier other-observer counter. The available completed 48-contact coverage is a synthetic regression fixture. No historical 48-contact rendering result was inferred.

- CoP PvP `xrServer::MakeUpdatePackets` filters net-ready owned entities, `client_Destroy` erases disconnected players, and `CActor::net_Import` and `make_Interpolation` handle client state and movement. Delivered state and client motion need separate observations. [CoP server](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp) · [CoP actor network](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Actor_Network.cpp)
- xrRazom `XrrNetManager::update_host_connection_health` watches ready peers separately from the peer-avatar interpolation path. `CXrrPeerAvatar::make_Interpolation` and its correction-step setup distinguish network updates from moving engine bodies. Its small host session does not establish the ZoneM 48-contact capacity. [xrRazom connection health](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_manager.cpp) · [xrRazom peer interpolation](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp)
- Pinned Monolith keeps actor import and simulation interpolation distinct. ZoneM moves attached replicas through its bridge and Lua renderer, so the optional sidecar uses engine attachment transforms rather than substituting incoming player coordinates for rendered motion. [Monolith actor network](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Actor_Network.cpp) · [Reference pins](references.md)

The capture integration checks the stock readback order. ZoneM writes `rendered.txt` before its actor mailbox, and the existing paired harness requires matching sequences. As in the CoP and Monolith `M_CL_UPDATE` paths and xrRazom's `CXrrPeerAvatar` correction loop, fresh network state and an advancing render-side observation are distinct. The opt-in fixture used the real TLS relay and synthetic observers at 48 clients through individual churn and a shared outage. Both observers supplied all 47 peer records and fresh matched transforms in both welcomes. The 32-client fixture verified default-off behavior. No native game was started.

```powershell
node --test --test-concurrency=1 test/mixed-crowd-health.test.mjs
node --test --test-concurrency=1 --test-name-pattern '48 opted-in TLS clients|30 moving bots' test/mixed-soak.test.mjs
```
