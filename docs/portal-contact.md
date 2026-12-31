# Native changer contact smoke test

The [native portal tour](portal-live.md) verified the destination load path with 54 direct requests across 33 maps. The separate cold-start run passed 21 of 21 registered maps. This probe checks the source side of two stock routes by placing one disposable worker actor at the same source-map waypoints as the stock confirmation dialog. The native changer owns the transition from there.

```powershell
# Inspect the pinned route pair and handoff points without opening a game
node harness/portal-contact.mjs

# Run once from a closed, verified, disposable Game source
$source = 'E:/Test/DisposableZoneM/Game'
node harness/portal-contact.mjs --live --source $source --work .local/portal-contact-roundtrip
```

The work folder must be new and outside the source Game. Its parent must exist. The defaults use `.local/mapdata8`, `.local/portal-batch/combined-coverage.json`, and `.local/geometry13/stock-surface`. Use `--portal-dir`, `--audit`, and `--geometry-root` for equivalent local data. `--timeout-ms` bounds each wait and defaults to 90000. The run keeps the private worker and its native autosaves and logs in the work folder. Ctrl+C requests the usual worker cleanup.

| Direction | Stock handoff | Named native changer |
| --- | --- | --- |
| Cordon → Garbage | `esc_space_restrictor_to_garbage_drop` | `esc_level_changer_to_garbage_1` |
| Garbage → Cordon | `gar_space_restrictor_to_escape_1_drop` | `gar_level_changer_to_escape_1` |

The offline plan requires a verified scripted route, a silent serialized native changer, and a unique native packet destination for each direction on its source map. The live probe waits for a living actor and the matching named, enabled object in the stock binder registry. It confirms that the current actor is at least 8 m from the handoff and that the engine patrol point matches the audited handoff. It records the actual actor, changer, and waypoint, then calls `actor:set_actor_position(waypoint)` once. Its request contains only source-map data.

An additive observer wraps `CALifeUpdateManager__on_before_change_level` in the disposable worker. It reads the engine packet's GVID, LVID, position and angles, restores the read cursor, and calls the original stock handler. The harness requires those fields to match the selected native changer's authored destination, the source actor to be near the handoff at dispatch, and the same actor ID to appear in the destination in the same process. Three advancing samples must show a settled arrival with at least one acceptable short step through the static geometry validator. Both directions and a clean native quit must pass. The report keeps partial placement, packet and actor evidence if a leg fails.

The probe exercises stock contact after a test placement. Walking to the changer, the route discovery and confirmation UI, quest access, and ZoneM travel between independent workers remain separate checks.

## References and verification

- CoP uses `CLevelChanger::feel_touch_contact` to require a living actor and shape contact. `feel_touch_new` emits `M_CHANGE_LEVEL` for a silent changer, `xrServer::OnMessage` broadcasts the accepted change, and `CLevel::ClientReceive` reconnects. PvP map possession and reconnect use the shared match level. [CoP changer](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/level_changer.cpp#L111-L142) · [Server handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/xrServer.cpp#L536) · [Client handling](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level_network_messages.cpp#L297)
- xrRazom intercepts the transition after reading the native packet, restores its cursor, and suppresses blind peer contact during loading. The peer otherwise requests a host transition, and the host broadcasts the shared level load and clears readiness. This probe uses the observation boundary in a single saved world. [Packet interception](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/alife_update_manager.cpp#L197-L213) · [Peer and host handling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_net_level_change.cpp#L220-L256)
- Pinned Monolith schedules shape contact in `CLevelChanger::shedule_Update`, sends the authored fields in `feel_touch_new`, and calls the stock Lua before-change hook in `CALifeUpdateManager::change_level`. Stock `bind_level_changer.script` registers the live named object and `ui_sr_teleport.script::OnMsgOk` sets the actor at `patrol(path):point(0)`. ZoneM's existing client playtest already uses these two patrol paths. The contact probe separates that source placement from the earlier direct transition tour and leaves production routing in place. [Monolith contact](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_changer.cpp#L107-L145) · [Monolith Lua hook](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/alife_update_manager.cpp#L175-L185) · [ZoneM client](../client/gamedata/scripts/zonem.script)

The stock dry run found both reciprocal handoffs. The focused tests passed, including duplicate-destination refusal, receipt checks, deferred placement when the changer is disabled, one-shot placement through a mocked Lua reload, and stock callback cursor preservation. The first live run reached Garbage but rejected two zero vectors. The callback mock had assumed in-place vector writes. Original PvP, xrRazom and pinned Monolith all expose r_vec3 with pure_out_value in xrServerEntities/script_net_packet_script.cpp. The probe now reads both returned vectors before restoring the cursor.

A fresh Windows DX11 run passed both directions. Elapsed times from requesting the source handoff through three settled destination frames were 8,686 ms to Garbage and 7,344 ms to Cordon. The observed native game and level vertex IDs were 764 / 188617 and 369 / 338146. Both packet positions and angles matched the audited source data. Both destinations passed all four cardinal movement checks. The worker exited with code zero and released its lock. This verifies stock silent changer contact after placement on two handoff points. It does not exercise player approach, the initial dialogue or quest rules.

```powershell
node --test test/portal-contact.test.mjs test/portal-live.test.mjs test/portal-batch.test.mjs test/portal-coverage.test.mjs test/portals.test.mjs
```

For each follow-up, recheck CoP server and client, xrRazom host and peer, pinned Monolith and the current ZoneM path using the [reference guide](references.md). Run the targeted regression and preserve evidence and remaining limits before updating the roadmap. Keep private stock assets, installations and saves out of Git.
