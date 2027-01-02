# Optional server modules

The first three packages are implemented and available in the [module guide](README.md). This document records the original design. The implementation uses an in-memory Global panel below PDA news, per-character faction selection and an interior access boundary at the first house. See each package README for current behavior and live verification still needed. None is enabled by default. Credentials, world records and player data stay out of the download.

## Global chat in PDA Messages · `zm_pda_chat`

**Player flow** — Open **PDA → Messages**. Incoming player lines appear alongside normal news with a **Global** label, sender, time and text. **Write** opens a single-line composer. Enter sends, Escape cancels. Show one message only after RayLink echoes it. Keep the existing chat key and the player's HUD feed preference.

1. Subscribe to [`coop_on_chat`](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/gamedata/scripts/coop_main.script#L154-L181) once per client. Use the sender from that event. Keep system notices separate. Strip control characters and game formatting from displayed names and bodies. Leave [RayLink's chat transport and command handling](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/gamedata/scripts/coop_core_chat.script) intact. Do not send a second packet, rebroadcast from a client or filter by map.
2. The English Anomaly 1.5.3 string `pda_btn_logs` is **Messages**. The engine opens `CUILogsWnd` via `eptLogs`. First try the stock news entry path used by `news_manager.script` and RayLink's chat fallback. Check that a log-only entry avoids duplicate HUD notifications, sound and persistent world news. Skip the second insertion if the fallback already reported the line.
3. Attach **Write** to that view while active and open the native composer (`coop_core_chat.open`). Restore focus to Messages on close. Confirm that the released client's UI callbacks allow this with the PDA open. If they do not, a small view hook needs review before shipping. No separate chat tab or new server history.

**ZoneM checks** — Feed one local echo, two consecutive identical messages, a world notice, a command, a name with markup and a map reload through a stubbed callback. Assert one row per player event, no replay on reopen and no duplicated handler. Test keyboard focus separately in the client.

## First-time character creator · `zm_character`

**Player flow** — A new player sees **Faction and starting gear → Review** in Anomaly's familiar layout. The preview shows the selected faction, starting area, kit and remaining points. **Back** keeps the draft. **Enter Zone** submits once. A returning player goes straight into their existing character.

1. Use the engine's [new-character offer](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/gamedata/scripts/coop_menu_char.script#L1488-L1552) as the trigger. A new launcher install, nickname change, travel or reconnect alone must never trigger creation. Honor the server's retirement and replacement-character rules.
2. Reuse the native choices, translated strings, icons, kit costs and spawn preview. A server can supply presentation assets and narrow its allowed choices. Keep story selection absent. Never accept a client-supplied balance, item list or arbitrary spawn position.
3. Prefer modifying the existing form through its XML and menu hooks. Confirm the module loads in the **pre-join** Lua state. If it cannot, expose a small optional presentation hook in the fork and keep the stock form as fallback. Use `join_choice` for the one-shot response. [Host planning and creation](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/gamedata/scripts/coop_menu_char.script#L704-L746) remain authoritative. Repeated offers refresh the same form. Show rejection reasons and allow correction without granting anything.

**ZoneM checks** — Replay new, existing and retired offers with recorded flags. Cover double-click, disconnect before and after confirmation, changed budget, rejected kit and renamed player. Assert one response per offer and no local character save or item grant.

## Housing · `zm_housing`

**Player flow** — Aim at a configured entrance in range. The normal interaction prompt identifies the property and shows **View property**, **Enter your home** or **Occupied**. The review shows the area, price in existing currency and a confirmation button. Recheck availability on confirmation. Losing a race returns **Already owned** without charging the player.

| Location | Data |
| --- | --- |
| Package | Stable property ID, map, entrance object reference, display string, price and optional existing storage reference |
| World authority | Schema version, property ID, stable owner reference, revision and last transaction receipt |
| Player view | Available, owned by you or occupied, current price and revision. No keys or private inventory |

Use [RayLink requests and host validation](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/docs/COOP_API.md#L234-L250) for a purchase intent containing only the property ID, expected revision and request ID. Resolve the sender from the session. Check the active map, actual proximity, configured price, owner and available funds on the authority. Serialize competing requests for one property. Bind ownership to a durable host-resolved identity. Never authorize by nickname, transient peer number or a player-writable field.

Keep private ownership in the server's native world save. Publish only the minimum status needed by clients. Follow the existing [world record pattern](https://github.com/GawdAwful-bit/ZoneM-RayLink/blob/25553a6be7e34913ba214c1251c296881c85a008/gamedata/scripts/coop_srv_world_records.script) for map changes. RayLink's shared world scope is visible to everyone. Verify a stable, private identity binding and recoverable debit plus ownership write before enabling purchases. A retried request must return the same receipt. An interrupted transaction must settle once or refund, including after restart.

Enforce entry and storage operations on the authority, including direct requests that bypass the prompt. Use existing doors and Anomaly containers. Keep ordinary camps, player stashes and treasure sites untouched. Exclude a property if its access cannot be enforced. No rent, upkeep, crafting or replacement inventory.

**ZoneM checks** — Simulate conflicting buyers, duplicate requests, wrong map, stale offer, insufficient funds, forced disconnect, save/reload, nickname change and unauthorized container access. Assert one owner, at most one debit and no cross-world ownership. Disable paid transactions until crash recovery passes.

## Delivery order

1. PDA projection and composer, then the first-join form. Verify both UI hooks against the pinned build.
2. Housing records and authorization with a fake ledger before connecting to the native ledger. Verify crash recovery before allowing purchases.
3. Export each package on its own and all three together. Check server switching, updates and missing dependencies with the launcher harness. Back up worlds before enabling stateful modules. Removing a package does not undo its saved data.
