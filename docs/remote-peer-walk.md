# Native walk through a remote peer

This probe uses one native Monolith client, a loopback ZoneM server, the shipped bridge and Lua renderer, and one authenticated stationary test peer. The remote peer enters through the normal server roster, so its body is the same attachment tree used for a regular player. The probe only adds an input driver and telemetry script to the disposable client.

## Run

Create a fresh disposable Anomaly 1.5.3 game root on the test drive with plain local `bin/`, `db/` and stock `fsgame.ltx`. Leave `appdata/` and `gamedata/` empty or absent. For `--mode visual`, stage the pinned client DX11 build with the visual-only attachment patch. For `--mode stock`, use a separate fresh game root with the pinned unpatched executable. The probe checks the runtime constructor for the selected mode and fails if it sees the other one. Keep the game inputs untouched during the trial. [Visual-only build](visual-only.md) · [Disposable layout checks](../harness/visual-only.mjs#L73)

```powershell
$env:TEMP=$env:TMP='E:\ZoneM\.local\temp98'
node harness/remote-peer-walk.mjs --live --mode visual --root .local/peer-walk-visual --output .local/peer-walk-visual.json
node harness/remote-peer-walk.mjs --live --mode stock --root .local/peer-walk-stock --output .local/peer-walk-stock.json
```

Use a new report filename for each run. The default geometry path is `.local/geometry13/stock-surface/levels/l01_escape`. Supply `--geometry` for a different extraction of the same pinned Cordon CFORM and AI graph. The runner verifies both hashes using the obstruction harness and checks the lane in both directions. It retains the disposable client, its logs, and the per-leg traces under `appdata/zonem`. The report records accepted server movement and clean shutdown, or the failing step. [Stock geometry preflight](../harness/remote-peer-walk.mjs#L24)

## Evidence required for a pass

1. The driver places the actor once at the west bank and waits for native physics to settle. It turns the actor and drives its bound forward key using Monolith's press, hold and release APIs. It walks east then west along the same 3.5 m course, with no placement during or between the four trials.
2. The first two trials use an empty roster. In the last two, the renderer must retain a visible root and standing skeletal body at the stationary server pose on every recorded sample. The driver checks the root collision flags in both modes and checks that the visual-only root and body have no physics shell.
3. Each occupied trial must sample the actor within 18 cm of the body axis and have at least two samples within 33 cm horizontally and 30 cm vertically. It must cross both sides, stay in the lane, and avoid discontinuous samples. Transit across the central 1.3 m must finish within 1.6 times the matching control plus 120 ms. The server must acknowledge the actor near each finishing bank with an advancing movement sequence.
4. Disconnecting the peer must remove it from both the server roster and the native client's attachment registry. The game must exit on the tokened quit command.

The pass applies to walking across one stationary standing peer from two directions. It leaves two independent native actors moving simultaneously, camera sweeps, crouched or wounded peers, and repeated crossings in a dense crowd for separate live probes. [Offline crowd safety audit](remote-player-safety.md)

## Reference decisions

- CoP PvP imports the remote actor's physics in `CActorMP::net_Import` and `CPHMovementControl::TryPosition` delegates to native character collision. On disconnect the match server kills the actor and may retain a corpse. The probe uses native local movement for the same physical question and observes ZoneM's separate attachment cleanup. [Remote actor import](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/actor_mp_client_import.cpp#L11) · [Native movement](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/PHMovementControl.cpp#L982) · [Disconnect](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/game_sv_mp.cpp#L632)
- xrRazom checks the owner's `PLAYER_STATE` before relaying it. `CXrrPeerAvatar` strips the local-player spawn flag, imports remote state for its actor avatar, and cleans up vehicle and held-device state on destroy. The ZoneM probe sends an ordinary authenticated peer pose through the server and measures the display attachment that the client creates for it. [Host relay](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_rpc_player_sync.cpp#L187) · [Avatar spawn](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L45) · [Avatar state](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L136) · [Destroy](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/player/xrr_peer_avatar.cpp#L386)
- Pinned Monolith's input bindings invoke the ordinary keyboard handlers. Its stock `SetParentLevel` registers the attachment and calls `CreatePhysicsShell`. ZoneM either uses the separate visual-only constructor or disables native contact flags on the stock bolt root. Walking the same lane with and without the shipped peer attachment tests the physical outcome of those branches. The terrain and input procedure follow the existing obstruction probe. [Monolith inputs](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/level_script.cpp#L1301) · [Attachment registration](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/script_attachment_manager.cpp#L1003) · [ZoneM constructor](../client/gamedata/scripts/zonem_render.script#L349) · [Native movement probe](movement-obstructions.md)

## Offline verification

```powershell
$env:ZONEM_CORDON_GEOMETRY='.local/geometry13/stock-surface/levels/l01_escape'
node --test test/remote-peer-walk.test.mjs
```

Five focused tests passed with the stock fixture. They validate lane selection, rejection of blocked or off-axis traces, discontinuities, invalid files, slow transit, one-time placement, stock input calls, cleanup, and input release on a missing peer. The Lua test mocks the engine bindings. Both native Windows modes passed on stock Cordon. In the first run, ground response produced a few centimetres of lateral drift per leg. A fixed compass heading missed the fourth start, so the driver now aims at the far bank from the measured position. It still places the actor only once. The original lane, crossing and overlap requirements are unchanged.

| Constructor | Clear forward / return | Occupied forward / return | Minimum horizontal distance to peer axis |
| --- | --- | --- | --- |
| Visual only | 469 / 470 ms | 469 / 469 ms | 93 / 104 mm |
| Stock fallback | 469 / 470 ms | 469 / 468 ms | 94 / 108 mm |

Both real clients were run separately against a stationary authenticated test peer. Each recorded four server movement acknowledgements and removed the departing peer. This measures standing transit through one visible body, without asserting that a camera, AI, or a moving crowd behaves identically.
