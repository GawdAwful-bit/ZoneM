# Multiplayer references

Use these snapshots for each roadmap task. The original CoP source is an early OpenXRay source upload. Check the corresponding code in the target Monolith revision as well. Local reference directories are ignored Git object stores and can be read without checking out or running upstream code.

| Reference | Local directory | Pinned source |
| --- | --- | --- |
| X-Ray PvP | .local/pvp46 | [Original CoP upload](https://github.com/OpenXRay/xray-16/tree/39c7348e42ff94b45c0924d093100af588664268/xrGame) |
| Anomaly co-op | .local/razom46 | [xrRazom](https://github.com/Riabkov/xray-monolith-xrRazom/tree/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom) |
| RayLink engine | .local/ray417 | [Dev 79](https://github.com/stormie-labs/RayLink-Engine/tree/6901ffec08e008dfd36745486b08f8adc9dee74f/src) |
| RayLink scripts and tests | .local/raylua417 | [Dev 79 scripts and tests](https://github.com/stormie-labs/RayLink-Coop/tree/c9c61d5da95403c2a9bdbfd4dfda8375f65ab20a) |
| xrMPE operations | .local/dsm417 | [Unofficial server manager](https://github.com/Rammaken/xrMPE_DSM/tree/4a22fee30deb79a8bf72775f2e175356d7a5b41b) |
| Target engine | .local/engine9 | [Monolith MT](https://github.com/themrdemonized/xray-monolith/tree/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame) |

~~~powershell
git -C .local/pvp46 show HEAD:xrGame/actor_mp_client.cpp
git -C .local/razom46 show HEAD:src/xrGame/xrRazom/player/xrr_peer_avatar.cpp
git -C .local/engine9 show HEAD:src/xrGame/actor_mp_client.cpp
~~~

The [xrRazom engine notes](https://github.com/Riabkov/xray-monolith-xrRazom/tree/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/docs/engine) are useful for finding entry points. Check the corresponding implementation. Check [upstream notices](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/NOTICE.txt) and [license](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/License.txt) before integrating upstream code. No derivative engine binaries are included here.

See the [RayLink comparison and executable tests](raylink-reference.md) for ownership, dedicated startup and cross-map behavior. The xrMPE manager only supplies launcher evidence.

## Scheduling distant fights

The [CoP match update](https://github.com/OpenXRay/xray-16/blob/39c7348e42ff94b45c0924d093100af588664268/xrGame/Level.cpp#L592-L593) selects all active objects. [Monolith](https://github.com/themrdemonized/xray-monolith/blob/5bfd2f82bd1f90800c9d40ca5b8e260e83c5cf12/src/xrGame/Level.cpp#L1064-L1067) retains the switch. The [workload comparison](active-objects.md) shows why that alone is insufficient.

xrRazom uses [player views](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/xrRazom/net/xrr_sched_views.cpp), [creature scheduling](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/CustomMonster.cpp#L344-L367), [stalker updates](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/ai/stalker/ai_stalker.cpp#L1559-L1566) and [weapon-owner distance](https://github.com/Riabkov/xray-monolith-xrRazom/blob/8fe4b7aacecf40817bf87e05c1e63d1f57285dcc/src/xrGame/Weapon.cpp#L1430-L1455). ZoneM's opt-in worker test uses the same nearest-player policy and the 100 m fallback for unknown facing. It keeps the stock update rate when faster, including the sniper branch. ZoneM supplies a bounded, expiring batch of accepted positions instead of relying on xrRazom's peer networking. It does not yet implement scope views, zones or footsteps. The switch is disabled by default.

The host publishes each accepted target revision once and clears scheduling after 1.6 seconds without an update, on an empty frame and before saving. The experimental path disables the single-camera combat move while the native peer list is active. [Host tests](../test/host-combat.test.mjs) cover the legacy fallback, publication, replay and expiry. Pass `--peers` to the [duel harness](../harness/native-duel.mjs) to require the peer marker without the full-active switch.
